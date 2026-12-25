import type Node from '../common/node';
import { NodeStatus, isDockerNode } from '../common/node';
import logger from './logger';
import { isNodeOperationPending } from './nodeOperations';
import { refreshNodePackageStatusForService } from './nodePackageStatus';
import * as nodeStore from './state/nodes';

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
 * own operations. Events for a node with a pending operation are ignored: the
 * operation removes and replaces containers and records the outcome itself.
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
  if (isNodeOperationPending(node.id)) return;

  if (event === 'start') {
    node.status = NodeStatus.running;
  } else if (node.status === NodeStatus.running) {
    // Nothing asked the container to stop, so treat this as a failure.
    node.status = NodeStatus.errorRunning;
    node.lastError = {
      operation: 'run',
      message: 'The container stopped unexpectedly. Check the node logs.',
      timestampMs: Date.now(),
    };
  } else if (node.status !== NodeStatus.errorRunning) {
    node.status = NodeStatus.stopped;
  }
  nodeStore.updateNode(node);
  refreshNodePackageStatusForService(node.id);
};
