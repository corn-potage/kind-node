import { statfs } from 'node:fs/promises';
import { currentSample } from '../../common/health';
import { NodeStatus, isDockerNode } from '../../common/node';
import { getUsedDiskSpace } from '../files';
import { cycleMs } from '../health/evaluate';
import { createHealthMonitor } from '../health/monitor';
import { getRuntime, publish } from '../health/runtime';
import logger from '../logger';
import { USER_NODE_PACKAGES_KEY, getNodePackages } from '../state/nodePackages';
import { USER_NODES_KEY, getNode, getNodes } from '../state/nodes';
import store from '../state/store';
import { getContainerRuntime } from './runtime';

let stop: (() => void) | undefined;

export const pollMetrics = async (signal: AbortSignal, stoppedOnly = false) => {
  const nodes = getNodes().filter((node) => {
    if (!node || !isDockerNode(node)) return false;
    if (node.status === NodeStatus.running)
      return !stoppedOnly && !!node.runtime.processIds?.[0];
    // Reconciliation retires the sample when the path or lifecycle changes.
    return (
      !currentSample(getRuntime().resources[node.id]) &&
      [
        NodeStatus.stopped,
        NodeStatus.errorRunning,
        NodeStatus.errorStarting,
      ].includes(node.status)
    );
  });
  const runtime = getContainerRuntime();
  const stats = nodes.some((node) => node.status === NodeStatus.running)
    ? await runtime.usage().catch((error): never[] => {
        logger.error('Unable to poll container metrics', error);
        return [];
      })
    : [];
  await Promise.allSettled(
    nodes.map(async (node) => {
      const id = node.id;
      const container = node.runtime.processIds?.[0];
      const current = () => {
        const latest = getNode(id);
        return (
          !signal.aborted &&
          latest &&
          latest.runtime.dataDir === node.runtime.dataDir &&
          latest.runtime.processIds?.[0] === container &&
          latest.status === node.status &&
          latest.lastStartedTimestampMs === node.lastStartedTimestampMs
        );
      };
      const running = node.status === NodeStatus.running;
      const usage = running
        ? stats.find((row) => row.id === container)
        : undefined;
      const dir = node.runtime.dataDir;
      const [fs, disk, details] = await Promise.all([
        dir ? statfs(dir).catch((): undefined => undefined) : undefined,
        dir
          ? getUsedDiskSpace(dir).catch((): undefined => undefined)
          : undefined,
        !running && container
          ? runtime.inspect(container).catch((): undefined => undefined)
          : undefined,
      ]);
      if (!current()) return;
      publish({
        kind: 'resources',
        id,
        value: {
          at: Date.now(),
          memory: Number.isFinite(usage?.memoryPercent)
            ? usage.memoryPercent
            : undefined,
          cpu: Number.isFinite(usage?.cpuPercent)
            ? usage.cpuPercent
            : undefined,
          disk,
          oom: details?.oomKilled,
          freeDisk: fs ? (fs.bavail * fs.bsize) / 1e9 : undefined,
          totalDisk: fs ? (fs.blocks * fs.bsize) / 1e9 : undefined,
        },
      });
    }),
  );
};

export const initialize = () => {
  stop?.();
  const monitor = createHealthMonitor();
  const reconcile = () => monitor.reconcile(getNodePackages(), getNodes());
  const offPackages = store.onDidChange(USER_NODE_PACKAGES_KEY, reconcile);
  const stopHealth = monitor.start(getNodePackages, getNodes);
  const controller = new AbortController();
  let busy = false;
  let rescanStopped = false;
  const run = async (stoppedOnly = false) => {
    if (busy) {
      if (stoppedOnly) rescanStopped = true;
      return;
    }
    busy = true;
    try {
      await pollMetrics(controller.signal, stoppedOnly);
    } catch (error) {
      logger.error('Unable to poll container metrics', error);
    } finally {
      busy = false;
      if (rescanStopped && !controller.signal.aborted) {
        rescanStopped = false;
        void run(true);
      }
    }
  };
  // Refresh disk sizes as soon as clients stop, without polling running
  // containers more frequently or overlapping expensive directory scans.
  const offNodes = store.onDidChange(USER_NODES_KEY, () => {
    reconcile();
    void run(true);
  });
  void run();
  const timer = setInterval(run, cycleMs);
  stop = () => {
    clearInterval(timer);
    controller.abort();
    offNodes();
    offPackages();
    stopHealth();
  };
};
export const onExit = () => {
  stop?.();
  stop = undefined;
};
