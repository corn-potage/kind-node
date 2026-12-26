import { randomUUID } from 'node:crypto';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import type Node from '../common/node';
import {
  type NodeId,
  type NodePackage,
  type NodeRuntime,
  type NodeService,
  NodeStatus,
  NodeStoppedBy,
  createNodePackage,
} from '../common/node';
import type { ConfigValuesMap } from '../common/nodeConfig';
import {
  type NodePackageSpecification,
  type NodeSpecification,
  isErigonNetworkUnsupported,
} from '../common/nodeSpec';
import { createNodeStorage, getNodeSpecificationsFolder } from './files';
import logger from './logger';
import { setLastRunningTime } from './node/setLastRunningTime';
import {
  type RemovalOptions,
  addNode,
  assertExpectedStoragePaths,
  assertOwnedStorageCanBeDeleted,
  deleteOwnedStorage,
  prepareNodeForRemoval,
  startNode,
  stopNode,
  withNodeOperations,
} from './nodeManager';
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
  const erigon = services.find(({ spec }) => spec.specId === 'erigon');
  if (erigon) {
    const packageNetwork = settings.configValues?.network;
    const clientNetwork =
      erigon.initialConfigValues?.network ??
      erigon.spec.execution.input?.defaultConfig?.network;
    if (
      isErigonNetworkUnsupported(erigon.spec, packageNetwork) ||
      isErigonNetworkUnsupported(erigon.spec, clientNetwork)
    ) {
      throw new Error('The selected network is not supported by Erigon.');
    }
    if (
      typeof packageNetwork === 'string' &&
      packageNetwork !== clientNetwork
    ) {
      throw new Error('Erigon must use the Ethereum package network.');
    }
  }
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

export const startNodePackage = (nodeId: NodeId) =>
  withNodeOperations([nodeId], () => startNodePackageUnlocked(nodeId));

const startNodePackageUnlocked = async (nodeId: NodeId) => {
  const node = nodePackageStore.getNodePackage(nodeId);
  if (!node)
    throw new Error(`Unable to start node package ${nodeId}. Not found.`);

  logger.info(`Starting node package ${JSON.stringify(node)}`);
  node.status = NodeStatus.starting;
  node.lastStartedTimestampMs = Date.now();
  node.stoppedBy = undefined;
  nodePackageStore.updateNodePackage(node);

  const startService = async (service: any) => {
    try {
      await startNode(service.node.id);
    } catch (e) {
      logger.error(`Unable to start node service: ${JSON.stringify(service)}`);
      node.status = NodeStatus.errorStarting;
      nodePackageStore.updateNodePackage(node);
      return Promise.reject(e);
    }
  };

  if (node.services.length === 2) {
    //TODO: support clients that don't have the following serviceIds
    const executionClient = node.services.find(
      (s) => s.serviceId === 'executionClient',
    );
    const consensusClient = node.services.find(
      (s) => s.serviceId === 'consensusClient',
    );

    if (executionClient) await startService(executionClient);
    if (consensusClient) await startService(consensusClient);
  } else {
    await Promise.all(node.services.map(startService));
  }

  if (node.status !== NodeStatus.errorStarting) {
    node.status = NodeStatus.running;
    setLastRunningTime(nodeId, 'node');
  }
  nodePackageStore.updateNodePackage(node);
};

export const stopNodePackage = (nodeId: NodeId, stoppedBy: NodeStoppedBy) =>
  withNodeOperations([nodeId], () =>
    stopNodePackageUnlocked(nodeId, stoppedBy),
  );

const stopNodePackageUnlocked = async (
  nodeId: NodeId,
  stoppedBy: NodeStoppedBy,
) => {
  const node = nodePackageStore.getNodePackage(nodeId);
  if (!node)
    throw new Error(`Unable to stop node package ${nodeId}. Not found.`);

  logger.info(`Stopping node package ${JSON.stringify(node)}`);
  node.status = NodeStatus.stopping;
  node.lastStoppedTimestampMs = Date.now();
  node.stoppedBy = stoppedBy;
  nodePackageStore.updateNodePackage(node);

  await Promise.all(
    node.services.map(async (service) => {
      try {
        await stopNode(service.node.id, stoppedBy);
      } catch (e) {
        logger.error(`Unable to stop node service: ${JSON.stringify(service)}`);
        node.status = NodeStatus.errorStopping;
        nodePackageStore.updateNodePackage(node);
      }
    }),
  );

  if (node.status !== NodeStatus.errorStopping) {
    node.status = NodeStatus.stopped;
  }
  nodePackageStore.updateNodePackage(node);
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

export const stopAllNodePackages = async (stoppedBy: NodeStoppedBy) => {
  const nodes = nodePackageStore.getNodePackages();
  const stopPromises: Promise<any>[] = [];
  nodes.forEach((node) => {
    if (node.status === NodeStatus.running) {
      stopPromises.push(stopNodePackage(node.id, stoppedBy));
    }
  });
  await Promise.all(stopPromises);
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
  const startPromises: Promise<any>[] = [];
  nodesToRestart.forEach((node) => {
    startPromises.push(startNodePackage(node.id));
  });
  await Promise.all(startPromises);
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
