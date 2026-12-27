import type Node from '../common/node';
import { NodeStatus, isDockerNode } from '../common/node';
import { NOTIFICATIONS } from './consts/notifications';
import logger from './logger';
import { isNodeOperationPending } from './nodeOperations';
import { refreshNodePackageStatusForService } from './nodePackageStatus';
import * as nodeStore from './state/nodes';
import { addNotification } from './state/notifications';

let upgradedClientExitHandler: ((nodeId: string) => void) | undefined;

/** Called when a client exits while its new version is being checked. */
export const setUpgradedClientExitHandler = (
  handler: (nodeId: string) => void,
) => {
  upgradedClientExitHandler = handler;
};

const findNodeByContainerId = (containerId: string): Node | undefined =>
  nodeStore
    .getNodes()
    .find(
      (node) =>
        node &&
        isDockerNode(node) &&
        node.runtime?.processIds?.includes(containerId),
    );

/**
 * Applies a container start or exit reported by Podman outside of KindNode's
 * own operations. A running client can exit while a package operation is
 * starting another client. Record that exit even while the package is busy.
 */
export const onContainerEvent = (
  containerId: string,
  event: 'start' | 'died',
) => {
  const node = findNodeByContainerId(containerId);
  if (!node) {
    // Init containers and containers KindNode doesn't manage.
    logger.info(`No node found with containerId ${containerId}`);
    return;
  }
  const hasPendingOperation = isNodeOperationPending(node.id);
  if (event === 'start') {
    if (hasPendingOperation) return;
    node.status = NodeStatus.running;
    node.lastError = undefined;
  } else if (node.status === NodeStatus.running) {
    // Nothing asked the container to stop, so treat this as a failure.
    node.status = NodeStatus.errorRunning;
    node.lastError = {
      operation: 'run',
      message: 'The container stopped unexpectedly. Check the node logs.',
      timestampMs: Date.now(),
    };
  } else {
    // A stop or replacement records its own outcome.
    return;
  }
  nodeStore.updateNode(node);
  refreshNodePackageStatusForService(node.id);
  if (
    event === 'died' &&
    node.runtime.upgrade &&
    !node.runtime.upgrade.failure
  ) {
    upgradedClientExitHandler?.(node.id);
  } else if (event === 'died' && !hasPendingOperation) {
    addNotification(
      NOTIFICATIONS.WARNING.NODE_RUN_ERROR,
      node.spec.displayName,
    );
  }
};

/** Checks for exits missed between Podman event streams. */
export const catchUpContainerEvents = async (
  isContainerRunning: (containerId: string) => Promise<boolean>,
) => {
  const ids = nodeStore
    .getNodes()
    .flatMap((node) =>
      node?.status === NodeStatus.running && isDockerNode(node)
        ? (node.runtime.processIds ?? [])
        : [],
    );
  await Promise.all(
    ids.map(async (id) => {
      try {
        if (!(await isContainerRunning(id))) onContainerEvent(id, 'died');
      } catch (error) {
        // An unavailable runtime does not establish that a client exited.
        logger.info(
          `Unable to check container ${id} after reconnecting.`,
          error,
        );
      }
    }),
  );
};
