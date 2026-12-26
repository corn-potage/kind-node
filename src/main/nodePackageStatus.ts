import {
  type NodeId,
  type NodePackage,
  NodeStatus,
  NodeStoppedBy,
} from '../common/node';
import logger from './logger';
import { isNodeOperationPending } from './nodeOperations';
import * as nodePackageStore from './state/nodePackages';
import * as nodeStore from './state/nodes';

const TRANSITIONAL = new Set<NodeStatus>([
  NodeStatus.starting,
  NodeStatus.stopping,
  NodeStatus.updating,
  NodeStatus.removing,
]);

const ERROR_PRIORITY = [
  NodeStatus.errorStarting,
  NodeStatus.errorStopping,
  NodeStatus.errorRunning,
  NodeStatus.error,
];

/**
 * A node package is only as ready as its services: any failed service makes
 * the package failed, and it only counts as running when every service runs.
 * Returns undefined while services are in a mixed or transitional state, so
 * the package keeps the status its last operation recorded.
 *
 * This is container state only. Sync health is judged separately from RPC
 * data, and user intent is kept in `stoppedBy`.
 */
export const deriveNodePackageStatus = (
  serviceStatuses: (NodeStatus | undefined)[],
): NodeStatus | undefined => {
  if (serviceStatuses.length === 0) return undefined;
  const error = ERROR_PRIORITY.find((status) =>
    serviceStatuses.includes(status),
  );
  if (error) return error;
  if (serviceStatuses.includes(undefined)) return NodeStatus.error;
  if (serviceStatuses.includes(NodeStatus.unknown)) return NodeStatus.unknown;
  if (serviceStatuses.every((status) => status === NodeStatus.running)) {
    return NodeStatus.running;
  }
  if (serviceStatuses.every((status) => status === NodeStatus.stopped)) {
    return NodeStatus.stopped;
  }
  return undefined;
};

export const getServiceStatuses = (nodePackage: NodePackage) =>
  nodePackage.services.map(({ node }) => nodeStore.getNode(node.id)?.status);

/**
 * Re-derives the status of the package that contains `serviceNodeId` after a
 * change observed outside a package operation, such as a container crash.
 */
export const refreshNodePackageStatusForService = (serviceNodeId: NodeId) => {
  try {
    const nodePackage =
      nodePackageStore.getNodePackageByServiceNodeId(serviceNodeId);
    if (!nodePackage || isNodeOperationPending(nodePackage.id)) return;
    const status = deriveNodePackageStatus(getServiceStatuses(nodePackage));
    if (status === undefined || status === nodePackage.status) return;
    logger.info(
      `Node package ${nodePackage.id} status ${nodePackage.status} -> ${status} from its services`,
    );
    nodePackage.status = status;
    if (status === NodeStatus.running || status === NodeStatus.stopped) {
      nodePackage.lastError = undefined;
    } else {
      const service = nodePackage.services.find(
        ({ node }) => nodeStore.getNode(node.id)?.status === status,
      );
      const error = service && nodeStore.getNode(service.node.id)?.lastError;
      if (error)
        nodePackage.lastError = { ...error, serviceId: service.serviceId };
    }
    nodePackageStore.updateNodePackage(nodePackage);
  } catch (error) {
    logger.error(error);
  }
};

/**
 * Sets each package's status from its reconciled services on launch. A
 * package with some clients running and others stopped has a failed client.
 */
export const reconcileNodePackages = () => {
  for (const nodePackage of nodePackageStore.getNodePackages()) {
    if (!nodePackage || isNodeOperationPending(nodePackage.id)) continue;
    try {
      const statuses = getServiceStatuses(nodePackage);
      let status = deriveNodePackageStatus(statuses);
      if (status === undefined && statuses.includes(NodeStatus.running)) {
        status =
          nodePackage.stoppedBy === NodeStoppedBy.user
            ? NodeStatus.errorStopping
            : NodeStatus.errorRunning;
      }
      if (status === undefined && TRANSITIONAL.has(nodePackage.status)) {
        // An operation was interrupted when the app last closed.
        status = NodeStatus.stopped;
      }
      if (status === undefined || status === nodePackage.status) continue;
      nodePackage.status = status;
      nodePackageStore.updateNodePackage(nodePackage);
    } catch (error) {
      logger.error(error);
    }
  }
};
