import { randomUUID } from 'node:crypto';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import type Node from '../common/node';
import {
  type NodeId,
  type NodeOperationError,
  type NodePackage,
  type NodeRuntime,
  type NodeService,
  NodeStatus,
  NodeStoppedBy,
  createNodePackage,
} from '../common/node';
import type { ConfigValuesMap } from '../common/nodeConfig';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../common/nodeSpec';
import { createNodeStorage, getNodeSpecificationsFolder } from './files';
import logger from './logger';
import { setLastRunningTime } from './node/setLastRunningTime';
import {
  type RemovalOptions,
  addNode,
  assertExpectedStoragePaths,
  assertOwnedStorageCanBeDeleted,
  createOperationError,
  deleteOwnedStorage,
  getErrorMessage,
  notifyOperationFailed,
  prepareNodeForRemoval,
  startNodeUnlocked,
  stopNodeUnlocked,
} from './nodeManager';
import { withNodeOperations } from './nodeOperations';
import {
  deriveNodePackageStatus,
  getServiceStatuses,
} from './nodePackageStatus';
import { assertPodmanStorageUnused } from './podman/removal';
import * as nodePackageStore from './state/nodePackages';
import * as nodeStore from './state/nodes';
import { createJwtSecretAtDirs } from './util/jwtSecrets';

// Created when adding a node and is used to pair a node spec and config
// for a specific node package service
export type AddNodePackageNodeService = {
  serviceId: string;
  serviceName: string;
  spec: NodeSpecification;
  initialConfigValues?: ConfigValuesMap;
};

type AddNodePackageSettings = {
  storageLocation?: string;
  configValues?: ConfigValuesMap;
};

export const addNodePackage = (
  nodeSpec: NodePackageSpecification,
  services: AddNodePackageNodeService[],
  settings: AddNodePackageSettings,
): Promise<NodePackage> => {
  const id = randomUUID();
  return withNodeOperations([id], () =>
    createNodePackageWithStorage(id, nodeSpec, services, settings),
  );
};

const createNodePackageWithStorage = async (
  id: NodeId,
  nodeSpec: NodePackageSpecification,
  services: AddNodePackageNodeService[],
  settings: AddNodePackageSettings,
): Promise<NodePackage> => {
  const storage = await createNodeStorage(id, settings.storageLocation);
  console.log('adding node package with dataDir: ', storage.dataDir);
  const nodeRuntime: NodeRuntime = {
    ...storage,
    usage: {
      diskGBs: [],
      memoryBytes: [],
      cpuPercent: [],
      syncedBlock: 0,
    },
  };
  const nodePackage: NodePackage = createNodePackage({
    id,
    spec: nodeSpec,
    runtime: nodeRuntime,
    initialConfigFromUser: settings.configValues,
  });
  nodePackageStore.addNodePackage(nodePackage);

  const nodesThatRequireJwtSecret: Node[] = [];
  const nodesThatRequireFiles: Node[] = [];
  for (let i = 0; i < services.length; i++) {
    const service = services[i];
    try {
      const nodePackageServiceSpec = nodeSpec?.execution?.services?.find(
        (serviceSpec) => {
          return serviceSpec.serviceId === service.serviceId;
        },
      );
      if (nodePackageServiceSpec) {
        // Only create required nodes right now?
        const node = await addNode(
          service.spec,
          settings.storageLocation,
          service.initialConfigValues,
        );
        console.log(
          'nodePackageManager: adding node with initialConfigValues: ',
          node,
          service.initialConfigValues,
        );
        const serviceNode: NodeService = {
          serviceId: service.serviceId,
          serviceName: service.serviceName,
          node,
        };
        nodePackage.services.push(serviceNode);
        nodePackageStore.updateNodePackage(nodePackage);
        if (nodePackageServiceSpec.requiresCommonJwtSecret) {
          nodesThatRequireJwtSecret.push(node);
        }
        if (nodePackageServiceSpec.requiresFiles) {
          nodesThatRequireFiles.push(node);
        }
      }
    } catch (e) {
      logger.error(`Unable to create node service: ${JSON.stringify(service)}`);
      throw e;
    }
  }
  // Creates the secret at root dir of the node
  //    node.runtime.dataDir + 'jwtsecret'
  await createJwtSecretAtDirs(
    nodesThatRequireJwtSecret.map((node) => node.runtime.dataDir),
  );

  // copy files from the Node Package dir "files" to nodesThatRequireFiles's
  //  dataDirs root dir
  if (nodesThatRequireFiles.length > 0) {
    const nodeSpecsPath = getNodeSpecificationsFolder();
    logger.info(`nodeSpecsPath: ${nodeSpecsPath}`);
    const waitProms = nodesThatRequireFiles.map((node) => {
      const source = path.join(nodeSpecsPath, nodePackage.spec.specId, 'files');
      const destination = node.runtime.dataDir;
      logger.info(`cp src dest:: ${source} ${destination}`);
      return cp(source, destination, { recursive: true });
    });
    await Promise.all(waitProms);
  }

  return nodePackage;
};

const SERVICE_START_ORDER = ['executionClient', 'consensusClient'];

/** Execution client first, then consensus client, then other services. */
const getServicesInStartOrder = (nodePackage: NodePackage) =>
  [...nodePackage.services].sort((a, b) => {
    const rank = (service: NodeService) => {
      const index = SERVICE_START_ORDER.indexOf(service.serviceId);
      return index === -1 ? SERVICE_START_ORDER.length : index;
    };
    return rank(a) - rank(b);
  });

/** A package operation also holds each of its services. */
const getPackageOperationIds = (packageId: NodeId) => [
  packageId,
  ...(nodePackageStore
    .getNodePackage(packageId)
    ?.services.map(({ node }) => node.id) ?? []),
];

const recordPackageFailure = (
  nodePackage: NodePackage,
  status: NodeStatus,
  error: NodeOperationError,
) => {
  const current = nodePackageStore.getNodePackage(nodePackage.id);
  if (!current) return;
  current.status = status;
  current.lastError = error;
  nodePackageStore.updateNodePackage(current);
};

/**
 * Starts every service of a node package, waiting for earlier operations on
 * the package or its services. The package only reports running when all of
 * its services run; otherwise the failure is recorded and the promise rejects.
 */
export const startNodePackage = async (packageId: NodeId) => {
  try {
    return await withNodeOperations(getPackageOperationIds(packageId), () =>
      startNodePackageUnlocked(packageId),
    );
  } catch (error) {
    notifyOperationFailed(
      'start',
      nodePackageStore.getNodePackage(packageId)?.spec.displayName,
    );
    throw error;
  }
};

const startNodePackageUnlocked = async (packageId: NodeId) => {
  const nodePackage = nodePackageStore.getNodePackage(packageId);
  if (!nodePackage)
    throw new Error(`Unable to start node package ${packageId}. Not found.`);

  logger.info(`Starting node package ${JSON.stringify(nodePackage)}`);
  nodePackage.status = NodeStatus.starting;
  nodePackage.lastStartedTimestampMs = Date.now();
  nodePackage.stoppedBy = undefined;
  nodePackageStore.updateNodePackage(nodePackage);

  for (const service of getServicesInStartOrder(nodePackage)) {
    try {
      await startNodeUnlocked(service.node.id);
    } catch (error) {
      logger.error(`Unable to start node service: ${service.serviceId}`);
      recordPackageFailure(
        nodePackage,
        NodeStatus.errorStarting,
        createOperationError('start', error, service.serviceId),
      );
      throw error;
    }
  }

  const statuses = getServiceStatuses(nodePackage);
  if (deriveNodePackageStatus(statuses) !== NodeStatus.running) {
    const notRunning = nodePackage.services.find(
      (_service, index) => statuses[index] !== NodeStatus.running,
    );
    const error = new Error(
      `${notRunning?.serviceName ?? 'A service'} stopped while the node was starting.`,
    );
    recordPackageFailure(
      nodePackage,
      NodeStatus.errorStarting,
      createOperationError('start', error, notRunning?.serviceId),
    );
    throw error;
  }

  const startedPackage =
    nodePackageStore.getNodePackage(packageId) ?? nodePackage;
  startedPackage.status = NodeStatus.running;
  startedPackage.lastError = undefined;
  nodePackageStore.updateNodePackage(startedPackage);
  setLastRunningTime(packageId, 'node');
  return nodePackageStore.getNodePackage(packageId);
};

/**
 * Stops every service of a node package, waiting for earlier operations on
 * the package or its services. If any service fails to stop, the package
 * records the failure and the promise rejects.
 */
export const stopNodePackage = async (
  packageId: NodeId,
  stoppedBy: NodeStoppedBy,
) => {
  try {
    return await withNodeOperations(getPackageOperationIds(packageId), () =>
      stopNodePackageUnlocked(packageId, stoppedBy),
    );
  } catch (error) {
    notifyOperationFailed(
      'stop',
      nodePackageStore.getNodePackage(packageId)?.spec.displayName,
    );
    throw error;
  }
};

const stopNodePackageUnlocked = async (
  packageId: NodeId,
  stoppedBy: NodeStoppedBy,
) => {
  const nodePackage = nodePackageStore.getNodePackage(packageId);
  if (!nodePackage)
    throw new Error(`Unable to stop node package ${packageId}. Not found.`);

  logger.info(`Stopping node package ${JSON.stringify(nodePackage)}`);
  nodePackage.status = NodeStatus.stopping;
  nodePackage.lastStoppedTimestampMs = Date.now();
  nodePackage.stoppedBy = stoppedBy;
  nodePackageStore.updateNodePackage(nodePackage);

  const results = await Promise.allSettled(
    nodePackage.services.map((service) =>
      stopNodeUnlocked(service.node.id, stoppedBy),
    ),
  );
  const failedIndex = results.findIndex(
    (result) => result.status === 'rejected',
  );
  if (failedIndex !== -1) {
    const failure = results[failedIndex] as PromiseRejectedResult;
    const service = nodePackage.services[failedIndex];
    logger.error(`Unable to stop node service: ${service.serviceId}`);
    recordPackageFailure(
      nodePackage,
      NodeStatus.errorStopping,
      createOperationError('stop', failure.reason, service.serviceId),
    );
    throw failure.reason;
  }

  const stoppedPackage =
    nodePackageStore.getNodePackage(packageId) ?? nodePackage;
  stoppedPackage.status = NodeStatus.stopped;
  stoppedPackage.lastError = undefined;
  nodePackageStore.updateNodePackage(stoppedPackage);
  return nodePackageStore.getNodePackage(packageId);
};

export const removeNodePackage = async (
  nodeId: NodeId,
  options: RemovalOptions,
): Promise<NodePackage> => {
  const nodePackage = nodePackageStore.getNodePackage(nodeId);
  if (!nodePackage)
    throw new Error(`Unable to remove node package ${nodeId}. Node not found.`);

  const serviceNodes = getPackageServiceNodes(nodePackage);
  assertPackageOwnsServices(nodePackage, serviceNodes);
  return withNodeOperations(
    [nodeId, ...serviceNodes.map(({ id }) => id)],
    async () => {
      const records = [nodePackage, ...serviceNodes];
      if (options.isDeleteStorage) {
        assertExpectedStoragePaths(records, options.expectedStoragePaths);
        for (const record of records)
          await assertOwnedStorageCanBeDeleted(record);
      }

      nodePackage.stoppedBy = NodeStoppedBy.user;
      nodePackage.status = NodeStatus.stopping;
      nodePackageStore.updateNodePackage(nodePackage);
      try {
        for (const node of serviceNodes) await prepareNodeForRemoval(node);
      } catch (error) {
        nodePackage.status = NodeStatus.errorStopping;
        nodePackageStore.updateNodePackage(nodePackage);
        throw error;
      }
      nodePackage.lastStoppedTimestampMs = Date.now();
      nodePackage.status = NodeStatus.stopped;
      nodePackageStore.updateNodePackage(nodePackage);

      if (options.isDeleteStorage) {
        await assertPodmanStorageUnused(
          records.map(({ runtime }) => runtime.dataDir),
        );
        for (const record of records) await deleteOwnedStorage(record);
      }

      for (const node of serviceNodes) {
        if (nodeStore.getNode(node.id)) nodeStore.removeNode(node.id);
      }
      return nodePackageStore.removeNodePackage(nodeId);
    },
  );
};

const getPackageServiceNodes = (nodePackage: NodePackage) =>
  nodePackage.services.map(({ node }) => nodeStore.getNode(node.id) ?? node);

const assertPackageOwnsServices = (
  nodePackage: NodePackage,
  services: Node[],
) => {
  const serviceIds = new Set(services.map(({ id }) => id));
  if (
    nodePackageStore
      .getNodePackages()
      .some(
        (other) =>
          other.id !== nodePackage.id &&
          other.services.some(({ node }) => serviceIds.has(node.id)),
      )
  ) {
    throw new Error(
      'Another node package references one of these services. Keep both packages until their service records can be repaired.',
    );
  }
};

export type BulkRemovalPlan = {
  nodeId: NodeId;
  storagePaths: string[];
}[];

export const getBulkRemovalPlan = async (): Promise<BulkRemovalPlan> => {
  const plan: BulkRemovalPlan = [];
  for (const nodePackage of nodePackageStore.getNodePackages()) {
    const serviceNodes = getPackageServiceNodes(nodePackage);
    assertPackageOwnsServices(nodePackage, serviceNodes);
    const records = [nodePackage, ...serviceNodes];
    for (const record of records) await assertOwnedStorageCanBeDeleted(record);
    plan.push({
      nodeId: nodePackage.id,
      storagePaths: records.map(({ runtime }) => runtime.dataDir),
    });
  }
  return plan;
};

export const removeAllNodePackages = async (plan: BulkRemovalPlan) => {
  const nodePackages = nodePackageStore.getNodePackages();
  const planById = new Map(plan.map((entry) => [entry.nodeId, entry]));
  if (
    planById.size !== nodePackages.length ||
    nodePackages.some(({ id }) => !planById.has(id))
  ) {
    throw new Error(
      'The installed nodes changed. Review their storage paths and try again.',
    );
  }

  for (const nodePackage of nodePackages) {
    assertExpectedStoragePaths(
      [nodePackage, ...getPackageServiceNodes(nodePackage)],
      planById.get(nodePackage.id)?.storagePaths,
    );
  }
  for (const { nodeId, storagePaths } of plan) {
    await removeNodePackage(nodeId, {
      isDeleteStorage: true,
      expectedStoragePaths: storagePaths,
    });
  }
};

const logRejected = (
  action: string,
  results: PromiseSettledResult<unknown>[],
) => {
  for (const result of results) {
    if (result.status === 'rejected') {
      logger.error(`${action}: ${getErrorMessage(result.reason)}`);
    }
  }
};

/** Stops running packages, continuing past packages that fail to stop. */
export const stopAllNodePackages = async (stoppedBy: NodeStoppedBy) => {
  const nodePackages = nodePackageStore
    .getNodePackages()
    .filter(
      ({ status }) =>
        status === NodeStatus.running || status === NodeStatus.errorRunning,
    );
  const results = await Promise.allSettled(
    nodePackages.map(({ id }) => stopNodePackage(id, stoppedBy)),
  );
  logRejected('stopAllNodePackages', results);
};

// Stop all running nodes to prevent unclean shutdowns
//  and mark them as stopped by a shutdown
export const onShutDown = () => {
  // do not block and await, limited shutdown time given
  stopAllNodePackages(NodeStoppedBy.shutdown);
};

export const restartNodePackagesNotStoppedByUser = async () => {
  const nodesToRestart = nodePackageStore
    .getNodePackages()
    .filter(
      (node) =>
        node.stoppedBy !== NodeStoppedBy.user &&
        node.status !== NodeStatus.running,
    );
  if (nodesToRestart.length > 0) {
    logger.info(
      `restartNodes: ${nodesToRestart
        .map((node) => node.spec.displayName)
        .join(', ')}`,
    );
  }
  const results = await Promise.allSettled(
    nodesToRestart.map(({ id }) => startNodePackage(id)),
  );
  logRejected('restartNodePackagesNotStoppedByUser', results);
};

/**
 * Restarts all of the nodes that were running prior to the previous
 * shutdown (ie. nodes.stoppedBy !== 'user') or app close.
 * Does not restart nodes that are already running.
 */
export const restartNodes = () => {
  restartNodePackagesNotStoppedByUser();
  // Todo: Create notification if a node restart fails
};
