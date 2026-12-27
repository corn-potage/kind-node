import type Node from '../../common/node';
import { catchUpContainerEvents, onContainerEvent } from '../containerEvents';
import logger from '../logger';
import { send } from '../messenger.js';
import { parsePodmanLogMetadata } from '../util/nodeLogUtils';
import * as metricsPolling from './metricsPolling';
import { type Subscription, getContainerRuntime } from './runtime';

/**
 * Background work that follows the container runtime: the event stream that
 * detects crashes (reconnected if it drops), metrics polling and the log
 * stream for the node shown in the UI.
 */

const EVENT_WATCH_RETRY_MS = 5000;
let eventWatch: Subscription | undefined;
let eventWatchRetry: ReturnType<typeof setTimeout> | undefined;
let isShuttingDown = false;
let isPollingMetrics = false;
let shouldCatchUpEvents = false;

const retryEventWatch = () => {
  if (isShuttingDown || eventWatchRetry) return;
  eventWatchRetry = setTimeout(() => {
    eventWatchRetry = undefined;
    ensureContainerEventWatch();
  }, EVENT_WATCH_RETRY_MS);
};

/** Safe to call repeatedly: only one event stream runs at a time. */
export const ensureContainerEventWatch = () => {
  // Keep the stream registered until close so two streams cannot overlap.
  if (isShuttingDown || eventWatch) return;
  clearTimeout(eventWatchRetry);
  eventWatchRetry = undefined;
  logger.info('Starting the container event watch');
  const runtime = getContainerRuntime();
  const catchUp = shouldCatchUpEvents;
  shouldCatchUpEvents = false;
  try {
    eventWatch = runtime.watchEvents(
      ({ id, status }) => {
        logger.info(`Container ${status} event`);
        onContainerEvent(id, status);
      },
      {
        onOpen: catchUp
          ? () => {
              catchUpContainerEvents(
                async (id) => (await runtime.inspect(id)).running,
              ).catch((error) => logger.error(error));
            }
          : undefined,
        onClose: () => {
          eventWatch = undefined;
          shouldCatchUpEvents = true;
          retryEventWatch();
        },
      },
    );
  } catch (error) {
    logger.error(error);
    eventWatch = undefined;
    shouldCatchUpEvents = shouldCatchUpEvents || catchUp;
    retryEventWatch();
  }
};

/** Watches container events and polls container metrics. */
export const startMonitoring = (isRuntimeReady: boolean) => {
  if (isRuntimeReady) ensureContainerEventWatch();
  if (!isPollingMetrics) {
    isPollingMetrics = true;
    metricsPolling.initialize();
  }
};

let logStream: Subscription | undefined;

export const stopSendingLogsToUI = () => {
  logStream?.stop();
  logStream = undefined;
};

/** Streams the node's container logs to the UI, replacing earlier streams. */
export const sendLogsToUI = (node: Node) => {
  stopSendingLogsToUI();
  const [containerId] = node.runtime.processIds ?? [];
  if (!containerId) {
    logger.info('No logs to send if there is no container.');
    return;
  }
  // Clients write to stdout or stderr (Geth and Lighthouse use stderr).
  logStream = getContainerRuntime().followLogs(containerId, (log) => {
    try {
      send('nodeLogs', parsePodmanLogMetadata(log, node.spec.specId));
    } catch (err) {
      logger.error(`Error parsing container log ${log}`, err);
      send('nodeLogs', { message: log });
    }
  });
};

export const onExit = () => {
  isShuttingDown = true;
  clearTimeout(eventWatchRetry);
  metricsPolling.onExit();
  eventWatch?.stop();
  stopSendingLogsToUI();
};
