import { randomUUID } from 'node:crypto';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import type { AddNodePackageNodeService } from '../common/node';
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
  isDockerNode,
} from '../common/node';
import {
  type ConfigValuesMap,
  getConfigString,
  getNetwork,
} from '../common/nodeConfig';
import { getServiceNodes } from '../common/nodeSelectors';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../common/nodeSpec';
import { validatePair } from './clientVersionManager';
import { assertStorageUnused } from './containers/containerOwnership';
import {
  inspectNodeContainer,
  removePackageNetwork,
} from './containers/nodeContainers';
import { createNodeStorage, getNodeSpecificationsFolder } from './files';
import { forgetHistory } from './history/recorder';
import logger from './logger';
import { assertPlannedStorageAbsent } from './managedStorage';
import { setLastRunningTime } from './node/setLastRunningTime';
import {
  type RemovalOptions,
  addNodeWithStorage,
  assertExpectedStoragePaths,
  assertOwnedStorageCanBeDeleted,
  createOperationError,
  deleteOwnedStorage,
  getErrorMessage,
  notifyOperationFailed,
  prepareNodeForRemoval,
  removeLegacyRunningContainers,
  removeNode,
  startNode,
  startNodeUnlocked,
  stopNodeUnlocked,
} from './nodeManager';
import {
  assertNodeStartsAllowed,
  isNodeOperationPending,
  withNodeOperations,
} from './nodeOperations';
import {
  deriveNodePackageStatus,
  getServiceStatuses,
} from './nodePackageStatus';
import * as nodePackageStore from './state/nodePackages';
import * as nodeStore from './state/nodes';
import {
  type JournalEntry,
  assertNoPendingOperation,
  beginRemoval,
  finishJournalEntry,
  hasPendingJournalOperation,
  matchesJournalResource,
  saveJournalEntry,
} from './state/operationJournal';
import {
  recordSyncMilestone,
  removeSyncMilestones,
} from './state/syncMilestones';
import { createJwtSecretAtDirs } from './util/jwtSecrets';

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
  const serviceIds = services.map(() => randomUUID());
  return withNodeOperations([id, ...serviceIds], () =>
    createNodePackageWithStorage(id, serviceIds, nodeSpec, services, settings),
  );
};

/**
 * Creates the package, its service nodes, their storage, JWT secret and spec
 * files as one unit. If any step fails, the records and storage folders this
 * attempt created are removed again and the original error is rethrown.
 * Nothing that existed before the attempt is touched.
 */
const createNodePackageWithStorage = async (
  id: NodeId,
  serviceIds: NodeId[],
  nodeSpec: NodePackageSpecification,
  services: AddNodePackageNodeService[],
  settings: AddNodePackageSettings,
): Promise<NodePackage> => {
  validatePair(
    nodeSpec,
    services,
    getConfigString(settings.configValues, 'network'),
  );
  const entry: JournalEntry & { kind: 'create-package' } = {
    id,
    kind: 'create-package',
    stage: 'creating',
    resources: [id, ...serviceIds].map((id) => ({ id })),
  };
  saveJournalEntry(entry);
  const allocate = async (index: number) => {
    const resource = entry.resources[index];
    const storage = await createNodeStorage(
      resource.id,
      settings.storageLocation,
      (dataDir) => {
        resource.dataDir = dataDir;
        saveJournalEntry(entry);
      },
    );
    Object.assign(resource, storage);
    saveJournalEntry(entry);
    return storage;
  };
  try {
    const storage = await allocate(0);
    logger.info(`adding node package with dataDir: ${storage.dataDir}`);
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
    const nodesThatRequireJwtSecret: Node[] = [];
    const nodesThatRequireFiles: Node[] = [];
    for (const [index, service] of services.entries()) {
      const nodePackageServiceSpec = nodeSpec?.execution?.services?.find(
        (serviceSpec) => serviceSpec.serviceId === service.serviceId,
      );
      if (!nodePackageServiceSpec) {
        throw new Error(
          `${nodeSpec.displayName} has no service ${service.serviceId}.`,
        );
      }
      const node = await addNodeWithStorage(
        serviceIds[index],
        service.spec,
        await allocate(index + 1),
        service.initialConfigValues,
      );
      const serviceNode: NodeService = {
        serviceId: service.serviceId,
        serviceName: service.serviceName,
        node: { id: node.id },
      };
      nodePackage.services.push(serviceNode);
      if (nodePackageServiceSpec.requiresCommonJwtSecret) {
        nodesThatRequireJwtSecret.push(node);
      }
      if (nodePackageServiceSpec.requiresFiles) {
        nodesThatRequireFiles.push(node);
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
      const results = await Promise.allSettled(
        nodesThatRequireFiles.map((node) => {
          const source = path.join(
            nodeSpecsPath,
            nodePackage.spec.specId,
            'files',
          );
          logger.info(`cp src dest:: ${source} ${node.runtime.dataDir}`);
          return cp(source, node.runtime.dataDir, { recursive: true });
        }),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }

    entry.stage = 'publishing';
    saveJournalEntry(entry);
    nodePackageStore.addNodePackage(nodePackage);
    finishJournalEntry(id);
    recordSyncMilestone(
      id,
      getNetwork(nodePackage.config.configValuesMap),
      'initial',
    );
    return nodePackage;
  } catch (error) {
    logger.error(`Unable to add node package ${nodeSpec.specId}`, error);
    try {
      await recoverPackageCreation(entry, 'in-process');
    } catch (cleanupError) {
      throw new Error(
        `${getErrorMessage(error)} Package creation needs recovery. ${getErrorMessage(cleanupError)}`,
        { cause: error },
      );
    }
    throw error;
  }
};

/** Caller holds the package and service locks. */
export const recoverPackageCreation = async (
  entry: JournalEntry & { kind: 'create-package' },
  recovery: 'in-process' | 'runtime-ready' | 'runtime-unavailable',
) => {
  const [packageResource, ...services] = entry.resources;
  const clientIds = new Set(services.map(({ id }) => id));
  const nodePackage = nodePackageStore.getNodePackage(entry.id);
  if (nodePackage) {
    if (
      entry.stage !== 'publishing' ||
      !matchesJournalResource(nodePackage, packageResource) ||
      nodePackage.services.length !== services.length ||
      new Set(nodePackage.services.map(({ node }) => node.id)).size !==
        services.length ||
      nodePackage.services.some(({ node }) => !clientIds.has(node.id)) ||
      services.some((resource) => {
        const node = nodeStore.getNode(resource.id);
        return !node || !matchesJournalResource(node, resource);
      })
    ) {
      throw new Error(
        'The package records do not match the interrupted creation.',
      );
    }
    for (const { id, dataDir, storageOwnership } of entry.resources) {
      if (!dataDir || !storageOwnership)
        throw new Error('The package has unverified storage.');
      const { directory, markerEntry } = await assertOwnedStorageCanBeDeleted({
        id,
        runtime: { dataDir, storageOwnership },
      });
      if (!directory || !markerEntry)
        throw new Error(`Package storage at "${dataDir}" is missing.`);
    }
    finishJournalEntry(entry.id);
    return;
  }
  if (
    nodePackageStore
      .getNodePackages()
      .some((other) =>
        other.services.some(({ node }) => clientIds.has(node.id)),
      )
  ) {
    throw new Error(
      'Another package references a client from the interrupted creation.',
    );
  }
  const owned = entry.resources.flatMap(({ id, dataDir, storageOwnership }) =>
    dataDir && storageOwnership
      ? [{ id, runtime: { dataDir, storageOwnership } }]
      : [],
  );
  for (const resource of entry.resources) {
    const node = nodeStore.getNode(resource.id);
    if (
      node &&
      (!clientIds.has(node.id) ||
        !matchesJournalResource(node, resource) ||
        node.lastStartedTimestampMs ||
        node.runtime.processIds?.length ||
        node.status === NodeStatus.running)
    ) {
      throw new Error(
        'A client from the interrupted creation has changed or has been started.',
      );
    }
    if (resource.dataDir && !resource.storageOwnership)
      await assertPlannedStorageAbsent(resource.id, resource.dataDir);
  }
  for (const record of owned) await assertOwnedStorageCanBeDeleted(record);
  if (owned.length && recovery === 'runtime-unavailable') {
    throw new Error(
      'Start Podman so KindNode can verify the interrupted setup folders are unused.',
    );
  }
  if (owned.length && recovery === 'runtime-ready')
    await assertStorageUnused(owned.map(({ runtime }) => runtime.dataDir));
  for (const record of owned) await deleteOwnedStorage(record);
  for (const { id } of services) {
    if (nodeStore.getNode(id)) nodeStore.removeNode(id);
  }
  finishJournalEntry(entry.id);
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
export const startNodePackage = async (
  packageId: NodeId,
  automatic = false,
) => {
  try {
    return await withNodeOperations(getPackageOperationIds(packageId), () =>
      startNodePackageUnlocked(packageId, automatic),
    );
  } catch (error) {
    notifyOperationFailed(
      'start',
      nodePackageStore.getNodePackage(packageId)?.spec.displayName,
    );
    throw error;
  }
};

const startNodePackageUnlocked = async (
  packageId: NodeId,
  automatic: boolean,
) => {
  assertNodeStartsAllowed();
  for (const id of getPackageOperationIds(packageId))
    assertNoPendingOperation(id);
  const nodePackage = nodePackageStore.getNodePackage(packageId);
  if (!nodePackage)
    throw new Error(`Unable to start node package ${packageId}. Not found.`);
  if (automatic && nodePackage.stoppedBy === NodeStoppedBy.user)
    return nodePackage;

  const servicesToStart = getServicesInStartOrder(nodePackage).filter(
    ({ node }) =>
      !automatic ||
      nodeStore.getNode(node.id)?.stoppedBy !== NodeStoppedBy.user,
  );
  if (automatic && servicesToStart.length === 0) return nodePackage;

  let preparedImages: Map<NodeId, string> | undefined;
  try {
    const serviceNodes = servicesToStart.map(({ node, serviceName }) => {
      const current = nodeStore.getNode(node.id);
      if (!current) throw new Error(`The ${serviceName} record is missing.`);
      return current;
    });
    preparedImages = await removeLegacyRunningContainers(serviceNodes);
  } catch (error) {
    recordPackageFailure(
      nodePackage,
      NodeStatus.errorStarting,
      createOperationError('start', error),
    );
    throw error;
  }
  if (
    automatic &&
    !preparedImages &&
    deriveNodePackageStatus(getServiceStatuses(nodePackage)) ===
      NodeStatus.running
  ) {
    return nodePackage;
  }

  logger.info(`Starting node package ${JSON.stringify(nodePackage)}`);
  nodePackage.status = NodeStatus.starting;
  nodePackage.lastStartedTimestampMs = Date.now();
  nodePackage.stoppedBy = undefined;
  nodePackageStore.updateNodePackage(nodePackage);

  // An explicit package start supersedes the previous stop for *every*
  // client, even if the first start fails before we reach its siblings.
  if (!automatic) {
    for (const { node } of servicesToStart) {
      const current = nodeStore.getNode(node.id);
      if (current?.stoppedBy === NodeStoppedBy.user)
        nodeStore.updateNode({ ...current, stoppedBy: undefined });
    }
  }
  for (const service of servicesToStart) {
    try {
      await startNodeUnlocked(service.node.id, {
        preparedImage: preparedImages?.get(service.node.id),
      });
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

  // A detached run can succeed even if the client exits immediately. Inspect
  // each client after all starts, including clients reused from an earlier try.
  await Promise.all(
    nodePackage.services.map(async ({ node: serviceNode }) => {
      const node = nodeStore.getNode(serviceNode.id);
      if (node?.status !== NodeStatus.running) return;

      try {
        const details = node.runtime.processIds?.length
          ? await inspectNodeContainer(node)
          : undefined;
        if (details?.running) return;
        throw new Error(
          'The container is no longer running. Check the node logs.',
        );
      } catch (error) {
        const current = nodeStore.getNode(serviceNode.id);
        if (current?.status !== NodeStatus.running) return;
        current.status = NodeStatus.errorRunning;
        current.lastError = createOperationError('run', error);
        nodeStore.updateNode(current);
      }
    }),
  );

  const statuses = getServiceStatuses(nodePackage);
  const notRunning = servicesToStart.find(
    ({ node }) => nodeStore.getNode(node.id)?.status !== NodeStatus.running,
  );
  if (notRunning || servicesToStart.length === 0) {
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
  startedPackage.status =
    deriveNodePackageStatus(statuses) ?? NodeStatus.errorRunning;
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

  return withNodeOperations(getPackageOperationIds(nodeId), async () => {
    const nodePackage = nodePackageStore.getNodePackage(nodeId);
    if (!nodePackage)
      throw new Error(`Node package ${nodeId} is no longer installed.`);
    const serviceNodes = getPackageServiceNodes(nodePackage);
    assertPackageOwnsServices(nodePackage, serviceNodes);
    const records = [nodePackage, ...serviceNodes];
    if (options.isDeleteStorage) {
      assertServiceRecordsPresent(nodePackage, serviceNodes);
      assertExpectedStoragePaths(records, options.expectedStoragePaths);
      for (const record of records)
        await assertOwnedStorageCanBeDeleted(record);
    }

    const removal = beginRemoval(
      'remove-package',
      records,
      options.isDeleteStorage,
    );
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
      saveJournalEntry({ ...removal, stage: 'removing-storage' });
      await assertStorageUnused(records.map(({ runtime }) => runtime.dataDir));
      for (const record of records) await deleteOwnedStorage(record);
    }

    saveJournalEntry({ ...removal, stage: 'removing-records' });
    for (const node of serviceNodes) {
      if (nodeStore.getNode(node.id)) nodeStore.removeNode(node.id);
    }
    // The clients' private network is no longer needed. Leaving it
    // behind is harmless, so a failure here doesn't stop the removal.
    await removePackageNetwork(nodeId).catch((error) =>
      logger.error('Unable to remove the node package network', error),
    );
    const removed = nodePackageStore.removeNodePackage(nodeId);
    finishJournalEntry(nodeId);
    removeSyncMilestones(nodeId);
    forgetHistory(records.map(({ id }) => id));
    return removed;
  });
};

const getPackageServiceNodes = (nodePackage: NodePackage) =>
  getServiceNodes(nodePackage, nodeStore.getNode);

// Without a client's record its storage can't be verified, so only removal
// that keeps the data is possible.
const assertServiceRecordsPresent = (
  nodePackage: NodePackage,
  serviceNodes: Node[],
) => {
  if (serviceNodes.length !== nodePackage.services.length) {
    throw new Error(
      'A client record of this node is missing. Remove the node with Keep Node Data selected.',
    );
  }
};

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
    assertServiceRecordsPresent(nodePackage, serviceNodes);
    const records = [nodePackage, ...serviceNodes];
    for (const record of records) await assertOwnedStorageCanBeDeleted(record);
    plan.push({
      nodeId: nodePackage.id,
      storagePaths: records.map(({ runtime }) => runtime.dataDir),
    });
  }
  for (const node of getStandaloneNodes()) {
    await assertOwnedStorageCanBeDeleted(node);
    plan.push({ nodeId: node.id, storagePaths: [node.runtime.dataDir] });
  }
  return plan;
};

export const removeAllNodePackages = async (plan: BulkRemovalPlan) => {
  if (
    plan.length !==
    nodePackageStore.getNodePackages().length + getStandaloneNodes().length
  )
    throw new Error(
      'The installed nodes changed. Review their storage paths and try again.',
    );
  const current = await getBulkRemovalPlan();
  const confirmed = new Map(
    plan.map((entry) => [entry.nodeId, entry.storagePaths]),
  );
  if (
    confirmed.size !== plan.length ||
    current.length !== plan.length ||
    current.some(({ nodeId, storagePaths }) => {
      const paths = confirmed.get(nodeId);
      return (
        !paths ||
        paths.length !== storagePaths.length ||
        storagePaths.some((path) => !paths.includes(path))
      );
    })
  )
    throw new Error(
      'The installed nodes changed. Review their storage paths and try again.',
    );
  for (const { nodeId, storagePaths } of current) {
    const remove = nodePackageStore.getNodePackage(nodeId)
      ? removeNodePackage
      : removeNode;
    await remove(nodeId, {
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

/** Stops packages that may still have running services, even after a failure. */
const mayNeedShutdown = (status: NodeStatus | undefined) =>
  status === NodeStatus.running ||
  status === NodeStatus.errorRunning ||
  status === NodeStatus.errorStopping ||
  status === NodeStatus.unknown ||
  status === NodeStatus.starting ||
  status === NodeStatus.stopping ||
  status === NodeStatus.updating ||
  status === NodeStatus.removing;

export const stopAllNodePackages = async (
  stoppedBy: NodeStoppedBy,
  onSettled?: () => void,
  running?: Set<NodeId>,
) => {
  const results = await Promise.allSettled(
    nodePackageStore.getNodePackages().map(({ id }) =>
      withNodeOperations(getPackageOperationIds(id), async () => {
        // A queued start or stop may have changed the package and its services.
        const nodePackage = nodePackageStore.getNodePackage(id);
        if (!nodePackage) return;
        const statuses = getServiceStatuses(nodePackage);
        if (
          !mayNeedShutdown(nodePackage.status) &&
          !statuses.some(mayNeedShutdown)
        ) {
          return;
        }
        try {
          if (running && nodePackage.stoppedBy !== NodeStoppedBy.user) {
            for (const { node } of getServicesInStartOrder(nodePackage)) {
              if (nodeStore.getNode(node.id)?.status === NodeStatus.running)
                running.add(node.id);
            }
          }
          await stopNodePackageUnlocked(
            id,
            nodePackage.stoppedBy === NodeStoppedBy.user
              ? NodeStoppedBy.user
              : stoppedBy,
          );
        } catch (error) {
          notifyOperationFailed('stop', nodePackage.spec.displayName);
          throw error;
        }
      }).finally(onSettled),
    ),
  );
  logRejected('stopAllNodePackages', results);
  return results.every(({ status }) => status === 'fulfilled');
};

const getStandaloneNodes = () => {
  const packageServiceIds = new Set(
    nodePackageStore
      .getNodePackages()
      .flatMap(({ services }) => services.map(({ node }) => node.id)),
  );
  return nodeStore
    .getNodes()
    .filter((node) => node && !packageServiceIds.has(node.id));
};

const getStandaloneContainerNodes = () =>
  getStandaloneNodes().filter(isDockerNode);

export const stopClientsForShutdown = async (
  onSettled?: () => void,
  running?: Set<NodeId>,
) => {
  const [packagesStopped, standaloneResults] = await Promise.all([
    stopAllNodePackages(NodeStoppedBy.shutdown, onSettled, running),
    Promise.allSettled(
      getStandaloneContainerNodes().map(({ id }) =>
        withNodeOperations([id], async () => {
          const node = nodeStore.getNode(id);
          if (node && mayNeedShutdown(node.status)) {
            if (node.status === NodeStatus.running) running?.add(id);
            await stopNodeUnlocked(id, NodeStoppedBy.shutdown);
          }
        }).finally(onSettled),
      ),
    ),
  ]);
  logRejected('stop standalone clients', standaloneResults);
  return (
    packagesStopped &&
    standaloneResults.every(({ status }) => status === 'fulfilled')
  );
};

// The snapshot is taken under the stop locks. Check again for user stops,
// deletion and outstanding operations before restoring each individual client.
export const restoreMaintenanceClients = async (running: Set<NodeId>) => {
  let restored = true;
  for (const id of running) {
    const node = nodeStore.getNode(id);
    if (
      !node ||
      node.stoppedBy !== NodeStoppedBy.shutdown ||
      node.status !== NodeStatus.stopped ||
      isNodeOperationPending(id) ||
      hasPendingJournalOperation(id)
    )
      continue;
    try {
      await startNode(id);
    } catch (error) {
      restored = false;
      logger.error('Unable to resume client after maintenance', error);
    }
  }
  return restored;
};

export const restartStandaloneClientsStoppedByShutdown = async () => {
  const results = await Promise.allSettled(
    getStandaloneContainerNodes()
      .filter(
        ({ status, stoppedBy }) =>
          status !== NodeStatus.running && stoppedBy === NodeStoppedBy.shutdown,
      )
      .filter(
        ({ id }) =>
          !isNodeOperationPending(id) && !hasPendingJournalOperation(id),
      )
      .map(({ id }) => startNode(id)),
  );
  logRejected('restart standalone clients', results);
};

export const restartNodePackagesNotStoppedByUser = async () => {
  const nodesToRestart = nodePackageStore
    .getNodePackages()
    .filter(
      (node) =>
        node.stoppedBy !== NodeStoppedBy.user &&
        !getPackageOperationIds(node.id).some(
          (id) => isNodeOperationPending(id) || hasPendingJournalOperation(id),
        ) &&
        !(
          node.services.length > 0 &&
          node.services.every(
            ({ node: service }) =>
              nodeStore.getNode(service.id)?.stoppedBy === NodeStoppedBy.user,
          )
        ),
    );
  if (nodesToRestart.length > 0) {
    logger.info(
      `restartNodes: ${nodesToRestart
        .map((node) => node.spec.displayName)
        .join(', ')}`,
    );
  }
  const results = await Promise.allSettled(
    nodesToRestart.map(({ id }) => startNodePackage(id, true)),
  );
  logRejected('restartNodePackagesNotStoppedByUser', results);
};
