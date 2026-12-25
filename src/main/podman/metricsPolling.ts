import { type MetricData, isDockerNode } from '../../common/node';
import { getUsedDiskSpace } from '../files';
import logger from '../logger';
import * as nodeStore from '../state/nodes';
import { getAllContainerMetrics } from './metrics';
import type { ContainerStats } from './types';

const METRICS_POLLING_INTERVAL = 15000; // 15 seconds
let monitoringInterval: ReturnType<typeof setTimeout>;

const removeOldItems = (data: MetricData[] | []) => {
  if (data.length === 0) {
    return;
  }
  const now = Date.now();
  const msIn24Hours = 24 * 60 * 60 * 1000;

  for (let i = data.length - 1; i >= 0; i--) {
    const item = data[i];
    if (now - item.x > msIn24Hours) {
      data.pop();
    } else {
      break;
    }
  }
};

const updateAllNodeMetrics = async () => {
  // get all nodes and filter for container nodes (isDocker legacy naming)
  const nodes = nodeStore.getNodes();
  const allContainerMetrics = await getAllContainerMetrics();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (isDockerNode(node)) {
      if (Array.isArray(node?.runtime?.processIds)) {
        try {
          const containerId = node.runtime.processIds[0];
          const matchedContainerMetrics = allContainerMetrics.find(
            (containerMetrics: ContainerStats) => {
              return containerMetrics.ContainerID === containerId;
            },
          );

          if (matchedContainerMetrics) {
            node.runtime.usage.memoryBytes =
              node.runtime.usage.memoryBytes || [];
            node.runtime.usage.cpuPercent = node.runtime.usage.cpuPercent || [];
            node.runtime.usage.diskGBs = node.runtime.usage.diskGBs || [];

            removeOldItems(node.runtime.usage.memoryBytes);
            removeOldItems(node.runtime.usage.cpuPercent);
            removeOldItems(node.runtime.usage.diskGBs);

            (node.runtime.usage.memoryBytes as MetricData[]).unshift({
              x: Date.now(), // timestamp
              y: matchedContainerMetrics.MemPerc, // percent
            });
            (node.runtime.usage.cpuPercent as MetricData[]).unshift({
              x: Date.now(), // timestamp
              y: matchedContainerMetrics.PercCPU, // percent
            });

            const getUsedDiskSpaceFunc = async () => {
              const { dataDir } = node.runtime;
              return getUsedDiskSpace(dataDir) || 0;
            };
            const diskGBs = (await getUsedDiskSpaceFunc()) as number;
            (node.runtime.usage.diskGBs as MetricData[]).unshift({
              x: Date.now(), // timestamp
              y: Number.parseFloat(diskGBs.toFixed(2)), // GBs
            });
          } else {
            node.runtime.usage.memoryBytes = [];
            node.runtime.usage.cpuPercent = [];
            node.runtime.usage.diskGBs = [];
          }
          // Only write usage: the rest of this copy may be stale after the
          // awaits above, and must not undo a start or stop.
          nodeStore.updateNodeUsage(node.id, node.runtime.usage);
        } catch (err) {
          logger.error('Error setting metrics for a node...');
          logger.error(err);
        }
      } else {
        // no containerId for a node
        // save a null data point? undefined/error data point?
      }
    }
  }
};

let isPolling = false;

/** Skips a poll while the previous one, such as a slow disk scan, runs. */
const pollMetrics = async () => {
  if (isPolling) return;
  isPolling = true;
  try {
    await updateAllNodeMetrics();
  } catch (err) {
    logger.error('Unable to poll container metrics', err);
  } finally {
    isPolling = false;
  }
};

export const initialize = () => {
  // Safe to call again: never leave a second interval running.
  clearInterval(monitoringInterval);
  pollMetrics();
  monitoringInterval = setInterval(pollMetrics, METRICS_POLLING_INTERVAL);
};

export const onExit = () => {
  clearInterval(monitoringInterval);
};
