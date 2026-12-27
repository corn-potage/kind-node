import { statfs } from 'node:fs/promises';
import { NodeStatus, isDockerNode } from '../../common/node';
import { getUsedDiskSpace } from '../files';
import { cycleMs } from '../health/evaluate';
import { createHealthMonitor } from '../health/monitor';
import { getRuntime, publish } from '../health/runtime';
import logger from '../logger';
import { USER_NODE_PACKAGES_KEY, getNodePackages } from '../state/nodePackages';
import { USER_NODES_KEY, getNode, getNodes } from '../state/nodes';
import store from '../state/store';
import { getAllContainerMetrics } from './metrics';
import { getContainerDetails } from './podman';

let stop: (() => void) | undefined;

export const pollMetrics = async (signal: AbortSignal) => {
  const nodes = getNodes().filter(
    (node) => node && isDockerNode(node) && node.runtime.processIds?.[0],
  );
  if (!nodes.length) return;
  const stats = await getAllContainerMetrics();
  await Promise.allSettled(
    nodes.map(async (node) => {
      const id = node.id;
      const container = node.runtime.processIds[0];
      const previous = getRuntime().resources[id]?.[0];
      const current = () => {
        const latest = getNode(id);
        return (
          !signal.aborted &&
          latest?.runtime.processIds?.[0] === container &&
          latest.status === node.status &&
          latest.lastStartedTimestampMs === node.lastStartedTimestampMs
        );
      };
      if (node.status !== NodeStatus.running) {
        if (
          !previous &&
          (node.status === NodeStatus.errorRunning ||
            node.status === NodeStatus.errorStarting ||
            node.status === NodeStatus.stopped)
        ) {
          const details = await getContainerDetails([container]);
          if (current())
            publish({
              kind: 'resources',
              id,
              value: {
                at: Date.now(),
                oom: details?.State?.OOMKilled === true,
              },
            });
        }
        return;
      }
      const usage = stats.find((row) => row.ContainerID === container);
      const dir = node.runtime.dataDir;
      const [fs, disk] = await Promise.all([
        statfs(dir).catch((): undefined => undefined),
        getUsedDiskSpace(dir).catch((): undefined => undefined),
      ]);
      if (!current()) return;
      publish({
        kind: 'resources',
        id,
        value: {
          at: Date.now(),
          memory: Number.isFinite(usage?.MemPerc) ? usage.MemPerc : undefined,
          cpu: Number.isFinite(usage?.PercCPU) ? usage.PercCPU : undefined,
          disk,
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
  const offNodes = store.onDidChange(USER_NODES_KEY, reconcile);
  const offPackages = store.onDidChange(USER_NODE_PACKAGES_KEY, reconcile);
  const stopHealth = monitor.start(getNodePackages, getNodes);
  const controller = new AbortController();
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await pollMetrics(controller.signal);
    } catch (error) {
      logger.error('Unable to poll container metrics', error);
    } finally {
      busy = false;
    }
  };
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
