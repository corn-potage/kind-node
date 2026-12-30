import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { PackageHealth } from '../common/health';
import type Node from '../common/node';
import {
  type NodeId,
  type NodeOperationError,
  type NodeRuntime,
  NodeStatus,
  NodeStoppedBy,
  createNode,
  getContainerName,
  isDockerNode,
} from '../common/node';
import { injectDefaultControllerConfig } from '../common/node-spec-tool/injectDefaultControllerConfig.js';
import { calcNewControllerConfig } from '../common/node-spec-tool/updateActiveControllerConfig.js';
import {
  type ConfigTranslationMap,
  type ConfigValuesMap,
  getNetwork,
} from '../common/nodeConfig';
import {
  pairConnected,
  validateUpgrade,
  verifyUpgrade,
} from './clientVersionManager';
import { publish } from './health/runtime';

import { checkDataCompatibility } from '../common/dataCompatibility';
import type { DockerExecution, NodeSpecification } from '../common/nodeSpec';
import { NOTIFICATIONS } from './consts/notifications.js';
import { setUpgradedClientExitHandler } from './containerEvents';
import { getStorageSubdirectories } from './containers/clientQuirks';
import {
  onExit as onExitContainerMonitoring,
  sendLogsToUI,
  stopSendingLogsToUI,
} from './containers/containerMonitoring';
import {
  assertStorageUnused,
  removeNodeContainers,
  verifyContainerOwnership,
} from './containers/containerOwnership';
import {
  getImageReference,
  getRetainedImageReference,
} from './containers/containerSpec';
import type { ImageCandidate } from './containers/imageDiscovery';
import {
  NETWORK_POLICY_LABEL,
  NETWORK_POLICY_VERSION,
} from './containers/networkPolicy';
import {
  ensurePackageNetwork,
  getImageVersion,
  getNodeNetwork,
  getRunCommandForDisplay,
  inspectNodeContainer,
  prepareNodeStart,
  startNodeContainer,
  stopNodeContainer,
} from './containers/nodeContainers';
import { getContainerRuntime } from './containers/runtime';
import {
  assertNodeStorageCanBeDeleted,
  checkAndOrCreateDir,
  createNodeStorage,
  deleteNodeStorageDirectory,
} from './files';
import { forgetHistory } from './history/recorder';
import logger from './logger';
import { setLastRunningTime } from './node/setLastRunningTime';
import {
  getCheckForControllerUpdate,
  stageOfferedImage,
} from './nodeLibraryManager.js';
import {
  areNodeStartsBlocked,
  assertNodeStartsAllowed,
  isNodeOperationPending,
  withNodeOperations,
} from './nodeOperations';
import { refreshNodePackageStatusForService } from './nodePackageStatus';
import { getNodeLibrary } from './state/nodeLibrary';
import {
  getNodePackageByServiceNodeId,
  getNodePackages,
} from './state/nodePackages';
import * as nodeStore from './state/nodes';
import { getNode } from './state/nodes.js';
import { addNotification } from './state/notifications.js';
import {
  type JournalEntry,
  assertNoPendingOperation,
  beginRemoval,
  finishJournalEntry,
  getJournalEntryForNode,
  hasPendingJournalOperation,
  journalResourceFor,
  matchesJournalResource,
  saveJournalEntry,
} from './state/operationJournal';
import { getRetainedStoragePaths } from './state/retainedStorage';
import { assertStoreMigrated } from './state/store';
import {
  applyRollback,
  assessRollback,
  completeUpgrade,
  isUpgradeUnverified,
  markNeedsRepair,
  previousRunRisk,
  rollbackMessage,
} from './upgradeRecovery';

const EMPTY_USAGE: NodeRuntime['usage'] = {
  diskGBs: [],
  memoryBytes: [],
  cpuPercent: [],
  syncedBlock: 0,
};

export const addNode = async (
  nodeSpec: NodeSpecification,
  storageLocation?: string,
  initialConfigFromUser?: ConfigValuesMap,
): Promise<Node> => {
  const id = randomUUID();
  const storage = await createNodeStorage(id, storageLocation);
  return addNodeWithStorage(id, nodeSpec, storage, initialConfigFromUser);
};

export const addNodeWithStorage = async (
  id: NodeId,
  nodeSpec: NodeSpecification,
  storage: Awaited<ReturnType<typeof createNodeStorage>>,
  initialConfigFromUser?: ConfigValuesMap,
): Promise<Node> => {
  const { dataDir } = storage;
  const nodeRuntime: NodeRuntime = {
    ...storage,
    usage: structuredClone(EMPTY_USAGE),
  };
  let node: Node;
  try {
    for (const directory of getStorageSubdirectories({ spec: nodeSpec })) {
      await checkAndOrCreateDir(path.join(dataDir, directory));
    }
    node = createNode({
      id,
      spec: nodeSpec,
      runtime: nodeRuntime,
      initialConfigFromUser,
    });
    nodeStore.addNode(node);
  } catch (error) {
    try {
      // A store change listener may throw after the record was written.
      if (nodeStore.getNode(id)?.runtime.dataDir === dataDir) {
        nodeStore.removeNode(id);
      }
      await deleteOwnedStorage({ id, runtime: nodeRuntime });
    } catch (cleanupError) {
      logger.error(cleanupError);
      throw new Error(
        `${getErrorMessage(error)} Could not roll back node storage at ${dataDir}: ${getErrorMessage(cleanupError)}`,
        { cause: error },
      );
    }
    throw error;
  }

  return node;
};

// Useful for users "ejecting" from using the UI
export const getNodeStartCommand = (nodeId: NodeId): string => {
  const node = nodeStore.getNode(nodeId);
  if (!node) {
    throw new Error(
      `Unable to get node start command ${nodeId}. Node not found.`,
    );
  }

  try {
    if (isDockerNode(node)) {
      const startCommand = getRunCommandForDisplay(node);
      return startCommand;
    }
  } catch (err) {
    logger.error(err);
  }
  return '';
};

export { withNodeOperations } from './nodeOperations';

export const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const createOperationError = (
  operation: NodeOperationError['operation'],
  error: unknown,
  serviceId?: string,
): NodeOperationError => ({
  operation,
  message: getErrorMessage(error),
  timestampMs: Date.now(),
  ...(serviceId ? { serviceId } : {}),
});

/**
 * Starts a node, waiting for any earlier operation on it to finish first.
 * Rejects with the failure after recording it on the node.
 */
export const startNode = async (nodeId: NodeId) => {
  try {
    return await withNodeOperations([nodeId], () => startNodeUnlocked(nodeId));
  } catch (error) {
    notifyOperationFailed('start', nodeStore.getNode(nodeId)?.spec.displayName);
    throw error;
  } finally {
    // Starting one client of a package can change the package's status.
    refreshNodePackageStatusForService(nodeId);
  }
};

const assertParentPackageAvailable = (nodeId: NodeId) => {
  const parentPackage = getNodePackages().find((nodePackage) =>
    nodePackage?.services.some(({ node }) => node.id === nodeId),
  );
  if (parentPackage) assertNoPendingOperation(parentPackage.id);
};

const HEALTH_CHECKED = new Set(['eth-l1', 'eth-l1-beacon']);

/** Caller must hold this node's operation lock. */
export const startNodeUnlocked = async (
  nodeId: NodeId,
  {
    finishingUpdate = false,
    preparedImage,
  }: { finishingUpdate?: boolean; preparedImage?: string } = {},
): Promise<Node> => {
  assertNodeStartsAllowed();
  if (!finishingUpdate) assertNoPendingOperation(nodeId);
  assertParentPackageAvailable(nodeId);
  const node = nodeStore.getNode(nodeId);
  if (!node) throw new Error(`Unable to start node ${nodeId}. Node not found.`);
  if (node.status === NodeStatus.running) {
    // A queued start that a previous start already satisfied.
    if (node.stoppedBy !== undefined) {
      node.stoppedBy = undefined;
      nodeStore.updateNode(node);
    }
    return node;
  }

  logger.info(`Starting node ${JSON.stringify(node)}`);
  if (node.runtime.upgrade?.failure) {
    // Starting a client that needs repair retries its new version.
    node.runtime.upgrade = {
      ...node.runtime.upgrade,
      failure: undefined,
      noticeTimestampMs: undefined,
      startedAtMs: Date.now(),
    };
  }
  node.status = NodeStatus.starting;
  node.lastStartedTimestampMs = Date.now();
  node.stoppedBy = undefined;
  nodeStore.updateNode(node);

  const wasPinned = node.runtime.pinnedImageId;
  try {
    if (!isDockerNode(node)) {
      throw new Error('KindNode can only start nodes that run in Podman.');
    }
    const containerIds = await startNodeContainer(node, preparedImage);
    // startNodeContainer persists initialization progress, so continue from the
    // stored record rather than the copy read before starting.
    const startedNode = nodeStore.getNode(nodeId) ?? node;
    startedNode.runtime.processIds = containerIds;
    startedNode.runtime.networkPolicyRestartPending = undefined;
    startedNode.status = NodeStatus.running;
    startedNode.stoppedBy = undefined;
    startedNode.lastError = undefined;
    nodeStore.updateNode(startedNode);
    setLastRunningTime(nodeId, 'nodeService');
    // Without health checks, a running container is the only check there is.
    if (
      isUpgradeUnverified(startedNode) &&
      !HEALTH_CHECKED.has(startedNode.spec.rpcTranslation)
    )
      finishUpgrade(startedNode);
    if (startedNode.runtime.pinnedImageId && !wasPinned) {
      // A moved tag pointed at a version that can't open this data.
      addNotification(
        NOTIFICATIONS.WARNING.CLIENT_VERSION_KEPT,
        startedNode.spec.displayName,
      );
    }
    return nodeStore.getNode(nodeId) ?? startedNode;
  } catch (err) {
    logger.error(err);
    const failedNode = nodeStore.getNode(nodeId) ?? node;
    failedNode.status = NodeStatus.errorStarting;
    failedNode.lastError = createOperationError('start', err);
    nodeStore.updateNode(failedNode);
    if (isUpgradeUnverified(failedNode)) {
      const recovered = await recoverFailedUpgradeUnlocked(
        nodeId,
        getErrorMessage(err),
      );
      if (recovered?.status === NodeStatus.running) return recovered;
    }
    throw new Error(
      `${node.spec.displayName} could not start. ${getErrorMessage(err)}`,
      { cause: err },
    );
  }
};

/**
 * Handles a new client version that failed its checks: goes back to the
 * previous version if it can safely open the current data and starts it,
 * otherwise keeps the data, stops the client and records how to repair it.
 * Returns the restarted client after a rollback. Caller holds the lock.
 */
export const recoverFailedUpgradeUnlocked = async (
  nodeId: NodeId,
  cause: string,
): Promise<Node | undefined> => {
  let node = nodeStore.getNode(nodeId);
  if (!node || !isUpgradeUnverified(node)) return undefined;
  const { upgrade } = node.runtime;
  if (
    [NodeStatus.running, NodeStatus.starting, NodeStatus.updating].includes(
      node.status,
    )
  ) {
    // A failed stop leaves the new process potentially live. Preserve the
    // stop error and require an explicit retry before any replacement.
    try {
      await stopNodeUnlocked(nodeId, NodeStoppedBy.nodeUpdate);
      node = nodeStore.getNode(nodeId);
    } catch (error) {
      const failed = nodeStore.getNode(nodeId);
      if (failed?.runtime.upgrade) {
        failed.stoppedBy = NodeStoppedBy.user;
        failed.runtime.upgrade.failure = {
          message: getErrorMessage(error),
          timestampMs: Date.now(),
        };
        nodeStore.updateNode(failed);
      }
      notifyOperationFailed('stop', node.spec.displayName);
      throw error;
    }
  }

  const runtime = getContainerRuntime();
  const changedImage = !!upgrade.from.id && upgrade.from.id !== upgrade.to.id;
  const retained =
    changedImage &&
    (await runtime.imageExists(upgrade.from.id).catch((): false => false));
  let decision = assessRollback(upgrade);
  // Without its image, only a previous spec with its own tag can go back.
  const previousTag = upgrade.from.spec && {
    ...node,
    spec: upgrade.from.spec,
    config: { ...node.config, configValuesMap: upgrade.from.configValuesMap },
  };
  if (
    decision.safe &&
    changedImage &&
    !retained &&
    (!previousTag || getImageReference(previousTag) === getImageReference(node))
  ) {
    decision = {
      safe: false,
      reason: 'The previous image is no longer available.',
    };
  }
  if (!decision.safe) {
    nodeStore.updateNode(markNeedsRepair(node, cause, decision.reason));
    addNotification(
      NOTIFICATIONS.WARNING.CLIENT_UPDATE_NEEDS_REPAIR,
      node.spec.displayName,
    );
    return undefined;
  }

  const message = rollbackMessage(node, cause);
  const restored = applyRollback(node, retained ? upgrade.from.id : undefined);
  restored.lastError = createOperationError('start', message);
  nodeStore.updateNode(restored);
  // The retained tag stays while the client runs its previous image.
  addNotification(NOTIFICATIONS.WARNING.CLIENT_ROLLED_BACK, message);
  try {
    return await startNodeUnlocked(nodeId, { finishingUpdate: true });
  } catch (error) {
    logger.error('The previous client version did not start either', error);
    return undefined;
  }
};

/** A client still checking its new version stopped by itself. */
const onUpgradedClientExit = (nodeId: NodeId) => {
  withNodeOperations([nodeId], () =>
    recoverFailedUpgradeUnlocked(nodeId, 'it stopped unexpectedly'),
  )
    .catch((error) =>
      logger.error('Unable to recover the client after its update', error),
    )
    .finally(() => refreshNodePackageStatusForService(nodeId));
};
setUpgradedClientExitHandler(onUpgradedClientExit);

/** Clears a verified version change and lets go of the retained image. */
const finishUpgrade = (node: Node, reportedVersion?: string) => {
  const completed = completeUpgrade(node, reportedVersion);
  nodeStore.updateNode(completed);
  getContainerRuntime()
    .untagImage(getRetainedImageReference(node))
    .catch((): undefined => undefined);
  return completed;
};

/**
 * Stops a node, waiting for any earlier operation on it to finish first.
 * Rejects with the failure after recording it on the node.
 */
export const stopNode = async (nodeId: NodeId, stoppedBy: NodeStoppedBy) => {
  try {
    return await withNodeOperations([nodeId], () =>
      stopNodeUnlocked(nodeId, stoppedBy),
    );
  } catch (error) {
    notifyOperationFailed('stop', nodeStore.getNode(nodeId)?.spec.displayName);
    throw error;
  } finally {
    refreshNodePackageStatusForService(nodeId);
  }
};

/** Caller must hold this node's operation lock. */
export const stopNodeUnlocked = async (
  nodeId: NodeId,
  stoppedBy: NodeStoppedBy,
): Promise<Node> => {
  const node = nodeStore.getNode(nodeId);
  if (!node) throw new Error(`Unable to stop node ${nodeId}. Node not found.`);
  const stopReason =
    node.stoppedBy === NodeStoppedBy.user ? NodeStoppedBy.user : stoppedBy;
  if (node.status === NodeStatus.stopped) {
    // Already stopped: only record who wants it to stay stopped.
    node.stoppedBy = stopReason;
    nodeStore.updateNode(node);
    return node;
  }

  logger.info(`Stopping node ${JSON.stringify(node)}`);
  node.status = NodeStatus.stopping;
  node.lastStoppedTimestampMs = Date.now();
  node.stoppedBy = stopReason;
  nodeStore.updateNode(node);

  try {
    if (!isDockerNode(node)) {
      throw new Error('KindNode can only stop nodes that run in Podman.');
    }
    await stopNodeContainer(node);
    node.status = NodeStatus.stopped;
    node.lastError = undefined;
    nodeStore.updateNode(node);
    return node;
  } catch (err) {
    logger.error(err);
    node.status = NodeStatus.errorStopping;
    node.lastError = createOperationError('stop', err);
    nodeStore.updateNode(node);
    throw new Error(
      `${node.spec.displayName} could not be stopped. ${getErrorMessage(err)}`,
      { cause: err },
    );
  }
};

export const notifyOperationFailed = (
  operation: 'start' | 'stop',
  displayName = 'Node',
) => {
  try {
    addNotification(
      operation === 'start'
        ? NOTIFICATIONS.WARNING.NODE_START_ERROR
        : NOTIFICATIONS.WARNING.NODE_STOP_ERROR,
      displayName,
    );
  } catch (error) {
    logger.error(error);
  }
};

const SETTINGS_LOCKED_STATUSES = new Set<NodeStatus>([
  NodeStatus.starting,
  NodeStatus.running,
  NodeStatus.stopping,
  NodeStatus.updating,
  NodeStatus.removing,
]);

/**
 * Validates new config values for a node against its current spec and
 * config. Keys the current spec doesn't define are rejected, so values
 * from a settings dialog opened before a client update can't be saved.
 * The storage location can't be changed here.
 */
export const validateNodeSettings = (
  node: Node,
  configValuesMap: unknown,
): ConfigValuesMap => {
  if (
    !configValuesMap ||
    typeof configValuesMap !== 'object' ||
    Array.isArray(configValuesMap)
  ) {
    throw new Error('The settings are not valid.');
  }
  const translation = node.spec.configTranslation ?? {};
  const current = node.config.configValuesMap ?? {};
  const validated: ConfigValuesMap = {};
  for (const [key, value] of Object.entries(configValuesMap)) {
    if (key === 'dataDir') continue;
    if (!Object.hasOwn(translation, key) && !Object.hasOwn(current, key)) {
      throw new Error(
        `The setting ${key} is not available for ${node.spec.displayName}. Close the settings and open them again.`,
      );
    }
    const isStringList =
      Array.isArray(value) && value.every((item) => typeof item === 'string');
    if (typeof value !== 'string' && !isStringList && value !== undefined) {
      throw new Error(`The value for ${key} is not valid.`);
    }
    validated[key] = value as ConfigValuesMap[string];
  }
  return validated;
};

/**
 * Saves a node's settings by ID as one update merged onto the stored config.
 * Waits for other operations on the node and refuses while it is running,
 * since settings only apply when the node starts.
 */
export const updateNodeSettings = (nodeId: NodeId, configValuesMap: unknown) =>
  withNodeOperations([nodeId], async () => {
    const node = nodeStore.getNode(nodeId);
    if (!node) throw new Error('The node no longer exists.');
    if (SETTINGS_LOCKED_STATUSES.has(node.status)) {
      throw new Error('Stop the node before changing its settings.');
    }
    const changes = validateNodeSettings(node, configValuesMap);
    const config: Node['config'] = {
      ...node.config,
      configValuesMap: {
        ...node.config.configValuesMap,
        ...changes,
        dataDir: node.config.configValuesMap?.dataDir,
      },
    };
    const pkg = getNodePackageByServiceNodeId(nodeId);
    if (
      pkg?.spec.specId === 'ethereum' &&
      (config.configValuesMap.serviceVersion !==
        node.config.configValuesMap.serviceVersion ||
        config.configValuesMap.network !== node.config.configValuesMap.network)
    ) {
      const proposed = { ...node, config };
      validateUpgrade(pkg, proposed, getNode);
      // The settings form may populate an omitted version or network with its
      // existing default. Only a change to the effective selection needs checks.
      if (
        getImageReference(proposed) !== getImageReference(node) ||
        getNetwork(config.configValuesMap) !==
          getNetwork(node.config.configValuesMap)
      ) {
        return nodeStore.updateNodeProperties(nodeId, {
          config,
          runtime: { ...node.runtime, pendingHealthCheck: true },
        });
      }
    }
    return nodeStore.updateNodeProperties(nodeId, { config });
  });

export const resetNodeConfig = (nodeId: NodeId) =>
  withNodeOperations([nodeId], async () => {
    const node = nodeStore.getNode(nodeId);
    if (!node) throw new Error('The node no longer exists.');
    if (SETTINGS_LOCKED_STATUSES.has(node.status))
      throw new Error('Stop the node before changing its settings.');
    assertNoPendingOperation(nodeId);
    const values: ConfigValuesMap = structuredClone(
      node.spec.execution.input?.defaultConfig ?? {},
    );
    const current = node.config.configValuesMap;
    const preserved = new Set([
      'network',
      'chainId',
      'dataDir',
      'serviceVersion',
    ]);
    if (
      node.runtime.initialized ||
      node.runtime.initCommandCompleted ||
      node.lastStartedTimestampMs
    ) {
      for (const [key, control] of Object.entries(
        node.spec.configTranslation ?? {},
      )) {
        if (control.hideFromUserAfterStart || control.initCommandConfig)
          preserved.add(key);
      }
    }
    for (const key of preserved) {
      if (Object.hasOwn(current, key))
        values[key] = structuredClone(current[key]);
      else delete values[key];
    }
    nodeStore.updateNodeProperties(nodeId, {
      config: { ...node.config, configValuesMap: values },
    });
  });

export type RemovalOptions = {
  isDeleteStorage: boolean;
  expectedStoragePaths?: string[];
};

type StorageRecord = {
  id: NodeId;
  runtime: Pick<NodeRuntime, 'dataDir' | 'storageOwnership'>;
};

export const assertExpectedStoragePaths = (
  records: StorageRecord[],
  expectedPaths?: string[],
) => {
  if (expectedPaths === undefined) {
    throw new Error('Confirm the storage paths before trying again.');
  }
  const expected = new Set(expectedPaths);
  const actual = new Set(records.map(({ runtime }) => runtime.dataDir));
  if (
    expected.size !== actual.size ||
    [...actual].some((p) => !expected.has(p))
  ) {
    throw new Error(
      'The storage paths changed. Reopen the removal dialog and confirm the current paths.',
    );
  }
};

const getOtherStoragePaths = (ownerId: NodeId) => {
  assertStoreMigrated();
  const packages = getNodePackages().filter(Boolean);
  const nodes = nodeStore.getNodes().filter(Boolean);
  return [
    ...[...nodes, ...packages]
      .filter(({ id }) => id !== ownerId)
      .map(({ runtime }) => runtime.dataDir),
    // Folders of lost records stay protected even without their owner.
    ...getRetainedStoragePaths(),
  ];
};

export const assertOwnedStorageCanBeDeleted = (record: StorageRecord) =>
  assertNodeStorageCanBeDeleted(
    record.id,
    record.runtime,
    getOtherStoragePaths(record.id),
  );

export const deleteOwnedStorage = async (record: StorageRecord) => {
  try {
    await deleteNodeStorageDirectory(
      record.id,
      record.runtime,
      getOtherStoragePaths(record.id),
    );
  } catch (error) {
    throw new Error(
      `Could not delete storage at ${record.runtime.dataDir}. Check that the folder is accessible, then retry. ${error instanceof Error ? error.message : error}`,
      { cause: error },
    );
  }
};

/** Caller must hold this node's operation lock. */
export const prepareNodeForRemoval = async (node: Node) => {
  const persist = () => {
    if (nodeStore.getNode(node.id)) nodeStore.updateNode(node);
  };
  node.stoppedBy = NodeStoppedBy.user;
  node.status = NodeStatus.stopping;
  persist();
  try {
    if (isDockerNode(node)) {
      const containerName = getContainerName(node);
      const knownIds = new Set(node.runtime.processIds ?? []);
      if (
        nodeStore
          .getNodes()
          .some(
            (other) =>
              other &&
              other.id !== node.id &&
              isDockerNode(other) &&
              (getContainerName(other) === containerName ||
                other.runtime.processIds?.some((id) => knownIds.has(id))),
          )
      ) {
        throw new Error('Another node references the same container.');
      }
      await removeNodeContainers(node);
    } else if (node.lastStartedTimestampMs || node.runtime.processIds?.length) {
      throw new Error('KindNode cannot verify shutdown for this node type.');
    }
  } catch (error) {
    node.status = NodeStatus.errorStopping;
    persist();
    throw new Error(
      `Could not confirm shutdown and container removal for ${node.spec.displayName}. Check that Podman is running and try again. ${error instanceof Error ? error.message : error}`,
      { cause: error },
    );
  }
  node.lastStoppedTimestampMs = Date.now();
  node.status = NodeStatus.stopped;
  persist();
};

export const removeNode = (
  nodeId: NodeId,
  options: RemovalOptions,
): Promise<Node> => {
  return withNodeOperations([nodeId], async () => {
    const node = nodeStore.getNode(nodeId);
    if (!node)
      throw new Error(`Unable to remove node ${nodeId}. Node not found.`);
    if (
      getNodePackages().some((nodePackage) =>
        nodePackage?.services.some(({ node }) => node.id === nodeId),
      )
    ) {
      throw new Error('Remove the node package to remove one of its services.');
    }
    if (options.isDeleteStorage) {
      assertExpectedStoragePaths([node], options.expectedStoragePaths);
      await assertOwnedStorageCanBeDeleted(node);
    }
    const removal = beginRemoval(
      'remove-node',
      [node],
      options.isDeleteStorage,
    );
    await prepareNodeForRemoval(node);
    if (options.isDeleteStorage) {
      saveJournalEntry({ ...removal, stage: 'removing-storage' });
      if (isDockerNode(node)) await assertStorageUnused([node.runtime.dataDir]);
      await deleteOwnedStorage(node);
    }
    saveJournalEntry({ ...removal, stage: 'removing-records' });
    const removed = nodeStore.removeNode(nodeId);
    finishJournalEntry(nodeId);
    forgetHistory([nodeId]);
    return removed;
  });
};

export const stopSendingNodeLogs = (nodeId?: NodeId) => {
  if (nodeId === undefined) {
    stopSendingLogsToUI();
    return;
  }
  const node = nodeStore.getNode(nodeId);
  if (isDockerNode(node)) {
    stopSendingLogsToUI();
  }
};

export const sendNodeLogs = (nodeId: NodeId) => {
  const node = nodeStore.getNode(nodeId);
  if (isDockerNode(node)) {
    sendLogsToUI(node);
  }
};

const compareSpecsAndUpdate = (
  node: Node,
  nodeLibraryConfigTranslation: ConfigTranslationMap | undefined,
) => {
  if (node.spec.configTranslation && nodeLibraryConfigTranslation) {
    const nodeSpecKeys = Object.keys(node.spec.configTranslation);
    const nodeLibraryKeys = Object.keys(nodeLibraryConfigTranslation);

    // Compare the two sets of keys
    const areKeysDifferent =
      nodeSpecKeys.length !== nodeLibraryKeys.length ||
      nodeSpecKeys.some((key) => !nodeLibraryKeys.includes(key)) ||
      nodeLibraryKeys.some((key) => !nodeSpecKeys.includes(key));

    // If the keys are different, overwrite node.spec.configTranslation
    if (areKeysDifferent) {
      node.spec.configTranslation = nodeLibraryConfigTranslation;
    } else if (
      node.spec.rpcTranslation === 'eth-l1-beacon' &&
      nodeLibraryConfigTranslation.checkpointSyncUrl &&
      nodeLibraryConfigTranslation.network
    ) {
      // Network presets can change providers without adding or removing keys.
      // Keep the saved network and any explicit checkpoint in configValuesMap.
      node.spec.configTranslation.network =
        nodeLibraryConfigTranslation.network;
      node.spec.configTranslation.checkpointSyncUrl =
        nodeLibraryConfigTranslation.checkpointSyncUrl;
    }
  }
};

/**
 * Node status must be stopped
 * Calls calcNewControllerConfig to get the new config, then updates the node.spec to newSpec.
 * Todo: restart the node if it was running before the update
 * @param nodeId
 * @param newSpec
 */
export const getNodeUpdateForDisplay = (nodeId: NodeId) => {
  const pending = getJournalEntryForNode(nodeId);
  const node = nodeStore.getNode(nodeId);
  if (
    pending?.kind === 'update-client' &&
    node &&
    matchesJournalResource(node, pending.resources[0])
  ) {
    return Promise.resolve(node.spec);
  }
  return getCheckForControllerUpdate(nodeId);
};

const UNVERIFIED_UPGRADE_NOTICE_MS = 30 * 60 * 1000;

const clientAnswered = (
  client: PackageHealth['clients'][string],
  since: number,
) =>
  client.available &&
  client.containerStatus === NodeStatus.running &&
  !!client.reading &&
  client.reading.observedAt >= since;

// A saved change to a stopped client, or a new client version, is confirmed
// once the client answers live checks: the pair check for a package,
// otherwise a reading of its own. A successful check clears the marker once.
// Normal polls never write.
export const confirmDeferredUpdates = (snapshot: PackageHealth) => {
  if (areNodeStartsBlocked()) return;
  const now = Date.now();
  for (const client of Object.values(snapshot.clients)) {
    const node = getNode(client.nodeId);
    const upgrading = isUpgradeUnverified(node);
    if (
      !node ||
      (!node.runtime.pendingHealthCheck && !upgrading) ||
      node.status !== NodeStatus.running ||
      isNodeOperationPending(node.id)
    )
      continue;
    const since = node.lastStartedTimestampMs ?? 0;
    const pkg = getNodePackageByServiceNodeId(node.id);
    const verified = pkg
      ? pairConnected(pkg, snapshot, since, now)
      : clientAnswered(client, since);
    if (!verified) {
      const { upgrade } = node.runtime;
      if (
        upgrading &&
        !upgrade.noticeTimestampMs &&
        now - Math.max(upgrade.startedAtMs, since) >
          UNVERIFIED_UPGRADE_NOTICE_MS
      ) {
        // Opening or migrating a large database can take a long time. Say
        // so once, and keep checking rather than rolling back.
        nodeStore.updateNode({
          ...node,
          runtime: {
            ...node.runtime,
            upgrade: { ...upgrade, noticeTimestampMs: now },
          },
        });
        addNotification(
          NOTIFICATIONS.WARNING.CLIENT_UPDATE_UNVERIFIED,
          node.spec.displayName,
        );
      }
      continue;
    }
    const confirmed = upgrading
      ? finishUpgrade(node, client.reading?.version)
      : node;
    confirmed.runtime.pendingHealthCheck = undefined;
    nodeStore.updateNode(confirmed);
    addNotification(
      upgrading
        ? NOTIFICATIONS.COMPLETED.CLIENT_UPDATED
        : NOTIFICATIONS.COMPLETED.CLIENT_CONFIGURATION_VERIFIED,
      node.spec.displayName,
    );
  }
};

export const applyNodeUpdate = async (nodeId: NodeId): Promise<boolean> => {
  const pkg = getNodePackageByServiceNodeId(nodeId);
  const locks = [
    nodeId,
    ...(pkg?.services.map((service) => service.node.id) ?? []),
  ];
  try {
    return await withNodeOperations(locks, async () => {
      const id = pkg?.id ?? nodeId;
      try {
        publish({ kind: 'update', id, value: nodeId });
        return await applyNodeUpdateUnlocked(nodeId);
      } catch (error) {
        const node = nodeStore.getNode(nodeId);
        if (node && getJournalEntryForNode(nodeId)?.kind === 'update-client') {
          nodeStore.updateNode({ ...node, updateAvailable: true });
          addNotification(
            NOTIFICATIONS.WARNING.CLIENT_UPDATE_ERROR,
            node.spec.displayName,
          );
        }
        throw error;
      } finally {
        publish({ kind: 'update', id });
      }
    });
  } finally {
    refreshNodePackageStatusForService(nodeId);
  }
};

type UpdateOutcome = 'verified' | 'pending' | 'rolledBack';

const applyNodeUpdateUnlocked = async (nodeId: NodeId): Promise<boolean> => {
  assertNodeStartsAllowed();
  const current = getNode(nodeId);
  if (!current)
    throw new Error(`Unable to update node ${nodeId}. Node not found.`);
  const pending = getJournalEntryForNode(nodeId);
  const retryingUpdate =
    pending?.kind === 'update-client' &&
    matchesJournalResource(current, pending.resources[0])
      ? pending
      : undefined;
  assertParentPackageAvailable(nodeId);
  if (!retryingUpdate) assertNoPendingOperation(nodeId);
  const restart =
    current.stoppedBy !== NodeStoppedBy.user &&
    (retryingUpdate?.restart ?? current.status === NodeStatus.running);
  const parent = getNodePackageByServiceNodeId(nodeId);
  const pkg = parent?.spec.specId === 'ethereum' ? parent : undefined;
  const verifyNow =
    restart &&
    pkg &&
    pkg.services.every(
      (s) =>
        s.node.id === nodeId ||
        getNode(s.node.id)?.status === NodeStatus.running,
    );
  // Starts the new version and checks it. A failure goes back to the
  // previous version when that is safe, otherwise leaves a repair path.
  const restartAndCheck = async (
    targetVersion: string,
  ): Promise<UpdateOutcome> => {
    // A rollback restores the previous spec or pins the previous image.
    const rolledBack = () => {
      const latest = getNode(nodeId);
      return (
        latest?.spec.version !== targetVersion || !!latest.runtime.pinnedImageId
      );
    };
    try {
      if (restart && getNode(nodeId).status !== NodeStatus.running) {
        await startNodeUnlocked(nodeId, { finishingUpdate: true });
        if (rolledBack()) return 'rolledBack';
      }
      if (!verifyNow) return 'pending';
      let result: Awaited<ReturnType<typeof verifyUpgrade>>;
      try {
        result = await verifyUpgrade(pkg, Date.now());
      } catch (error) {
        await recoverFailedUpgradeUnlocked(nodeId, getErrorMessage(error));
        if (rolledBack()) return 'rolledBack';
        throw error;
      }
      if (result === 'interrupted') return 'pending';
      if (result === 'pending') {
        addNotification(
          NOTIFICATIONS.WARNING.CLIENT_UPDATE_UNVERIFIED,
          getNode(nodeId).spec.displayName,
        );
        return 'pending';
      }
      const verified = getNode(nodeId);
      if (isUpgradeUnverified(verified)) finishUpgrade(verified);
      return 'verified';
    } catch (error) {
      // A rollback or a repair ends the update. The person can start or
      // update the client again.
      if (rolledBack() || getNode(nodeId)?.runtime.upgrade?.failure)
        finishJournalEntry(nodeId);
      throw error;
    }
  };
  const finish = (outcome: UpdateOutcome) => {
    finishJournalEntry(nodeId);
    if (outcome === 'rolledBack') return false;
    const updated = nodeStore.getNode(nodeId);
    if (updated.updateAvailable)
      nodeStore.updateNode({ ...updated, updateAvailable: false });
    if (outcome === 'verified')
      addNotification(
        NOTIFICATIONS.COMPLETED.CLIENT_UPDATED,
        updated.spec.displayName,
      );
    return true;
  };
  if (retryingUpdate && current.spec.version === retryingUpdate.targetVersion) {
    // The new config was saved. Retry the intended restart without downgrading.
    if (pkg) {
      validateUpgrade(pkg, current, getNode);
      if (!verifyNow) {
        current.runtime.pendingHealthCheck = true;
        nodeStore.updateNode(current);
      }
    }
    return finish(await restartAndCheck(current.spec.version));
  }
  let candidate: ImageCandidate | undefined;
  const availableSpec = await getCheckForControllerUpdate(nodeId, (image) => {
    candidate = image;
  });
  let node = getNode(nodeId);
  // After going back to a previous image, an update without a newer spec
  // retries the image the spec's tag points at, keeping the settings.
  const retryingImage = availableSpec
    ? availableSpec.version === node.spec.version &&
      !!(node.runtime.image || node.runtime.pinnedImageId)
    : !!node.runtime.pinnedImageId;
  if (availableSpec === undefined && !retryingImage) {
    logger.error('Unable to update node. No newer controller found.');
    addNotification(
      NOTIFICATIONS.WARNING.CLIENT_UPDATE_ERROR,
      node.spec.displayName,
    );
    return false;
  }
  const newSpec = retryingImage ? node.spec : availableSpec;
  if (!retryingImage) injectDefaultControllerConfig(newSpec);
  const newConfigValuesMap = retryingImage
    ? node.config.configValuesMap
    : calcNewControllerConfig(newSpec, node.config.configValuesMap);
  if (pkg)
    validateUpgrade(
      pkg,
      {
        ...node,
        spec: newSpec,
        config: { ...node.config, configValuesMap: newConfigValuesMap },
      },
      getNode,
    );
  const identity = candidate
    ? await stageOfferedImage(nodeId, candidate)
    : undefined;
  const target = identity
    ? {
        reference: getImageReference(node),
        id: identity.id,
        version: getImageVersion(identity, getImageReference(node)),
      }
    : undefined;
  assertNodeStartsAllowed();
  // Refuse a version that can't open the data before stopping anything.
  const compatibility = checkDataCompatibility(
    newSpec.specId,
    node.runtime.dataVersion ??
      node.runtime.image?.version ??
      (node.runtime.initialized || node.runtime.processIds?.length
        ? getImageReference(node)
        : undefined),
    target?.version ??
      getImageReference({
        ...node,
        spec: newSpec,
        config: { ...node.config, configValuesMap: newConfigValuesMap },
      }),
  );
  if (!compatibility.compatible) throw new Error(compatibility.reason);
  // An explicit retry may select the currently available newer spec. Save
  // its intent before continuing so another interruption is recoverable.
  const update: JournalEntry = {
    kind: 'update-client',
    stage: 'updating',
    id: nodeId,
    resources: [journalResourceFor(node)],
    targetVersion: newSpec.version,
    restart,
  };
  saveJournalEntry(update);
  if (node.status !== NodeStatus.stopped) {
    try {
      await stopNodeUnlocked(nodeId, NodeStoppedBy.nodeUpdate);
    } catch (error) {
      if (!retryingUpdate) finishJournalEntry(nodeId);
      addNotification(
        NOTIFICATIONS.WARNING.CLIENT_UPDATE_ERROR,
        node.spec.displayName,
      );
      throw new Error(
        `Unable to stop ${node.spec.displayName} before updating. ${getErrorMessage(error)}`,
        { cause: error },
      );
    }
  }

  node = getNode(nodeId);
  node.status = NodeStatus.updating;
  nodeStore.updateNode(node);

  // What to restore if the new version fails. An earlier unverified change
  // keeps the version that last passed its checks.
  const earlier = node.runtime.upgrade?.from;
  node.runtime.upgrade = {
    from: {
      ...(earlier ?? node.runtime.image),
      specVersion: earlier?.specVersion ?? node.spec.version,
      spec: earlier?.spec ?? structuredClone(node.spec),
      configValuesMap:
        earlier?.configValuesMap ??
        structuredClone(node.config.configValuesMap),
    },
    to: { specVersion: newSpec.version, ...target },
    startedAtMs: Date.now(),
    ...previousRunRisk(node.runtime.upgrade),
  };
  node.runtime.pinnedImageId = undefined;
  node.config.configValuesMap = newConfigValuesMap;
  node.spec = newSpec;
  if (pkg) node.runtime.pendingHealthCheck = !verifyNow;
  node.updateAvailable = false;
  if (!restart) {
    node.status = NodeStatus.stopped;
  }
  nodeStore.updateNode(node);
  saveJournalEntry({ ...update, stage: 'configured' });
  return finish(await restartAndCheck(newSpec.version));
};

/**
 * Prepares replacements for live legacy containers and removes only their
 * containers. The caller holds the locks for the affected nodes and package.
 */
export const removeLegacyRunningContainers = async (
  nodes: Node[],
  preserveRestartIntent = false,
): Promise<Map<NodeId, string> | undefined> => {
  const candidates = nodes.filter(isDockerNode);
  const containers = await Promise.all(
    candidates
      .filter(({ status }) => status === NodeStatus.running)
      .map(async (node) => {
        const ids = node.runtime.processIds ?? [];
        if (ids.length === 0) {
          throw new Error(
            `Could not identify the running container for ${node.spec.displayName}.`,
          );
        }
        const details = await inspectNodeContainer(node).catch((error) => {
          throw new Error(
            `Could not read the container state for ${node.spec.displayName}. ${getErrorMessage(error)}`,
            { cause: error },
          );
        });
        const current = nodeStore.getNode(node.id);
        if (current?.status !== NodeStatus.running) return undefined;
        if (!details.running) {
          current.status = NodeStatus.stopped;
          nodeStore.updateNode(current);
          return undefined;
        }
        return {
          node: current,
          isLegacy:
            details.labels[NETWORK_POLICY_LABEL] !== NETWORK_POLICY_VERSION,
        };
      }),
  );
  const legacy = containers.find((container) => container?.isLegacy);
  if (!legacy) return undefined;

  for (const node of candidates) await verifyContainerOwnership(node);

  const preparedImages = new Map<NodeId, string>();
  for (const node of candidates) {
    // Preflight can recover a legacy image ID. Keep it on the same record
    // that will be saved when the old container is removed.
    const current = containers.find((item) => item?.node.id === node.id)?.node;
    preparedImages.set(node.id, await prepareNodeStart(current ?? node));
  }

  // Check ownership before interrupting either client.
  const network = getNodeNetwork(legacy.node);
  if (network) await ensurePackageNetwork(network);

  assertNodeStartsAllowed();
  // Stop the consensus client before interrupting its execution endpoint.
  for (const container of containers.toReversed()) {
    if (!container) continue;
    const { node } = container;
    if (preserveRestartIntent) node.runtime.networkPolicyRestartPending = true;
    node.status = NodeStatus.stopping;
    nodeStore.updateNode(node);
    try {
      await removeNodeContainers(node);
    } catch (error) {
      node.status = NodeStatus.errorStopping;
      node.lastError = createOperationError('stop', error);
      nodeStore.updateNode(node);
      throw error;
    }
    node.status = NodeStatus.stopped;
    node.runtime.processIds = undefined;
    nodeStore.updateNode(node);
  }
  return preparedImages;
};

export const migrateRunningStandaloneNodes = async () => {
  for (const { id } of nodeStore.getNodes().filter(Boolean)) {
    if (areNodeStartsBlocked()) return;
    if (isNodeOperationPending(id) || hasPendingJournalOperation(id)) continue;
    try {
      await withNodeOperations([id], async () => {
        const node = nodeStore.getNode(id);
        if (
          !node ||
          !isDockerNode(node) ||
          node.stoppedBy === NodeStoppedBy.user ||
          getNodePackageByServiceNodeId(id)
        ) {
          return;
        }
        if (node.status === NodeStatus.running) {
          const preparedImages = await removeLegacyRunningContainers(
            [node],
            true,
          );
          if (preparedImages)
            await startNodeUnlocked(id, {
              preparedImage: preparedImages.get(id),
            });
        } else if (node.runtime.networkPolicyRestartPending) {
          await startNodeUnlocked(id, {
            preparedImage: await prepareNodeStart(node),
          });
        }
      });
    } catch (error) {
      logger.error(
        `Unable to migrate the running node ${id} to the current network policy.`,
        error,
      );
      notifyOperationFailed('start', nodeStore.getNode(id)?.spec.displayName);
    }
  }
};

const TRANSITIONAL_STATUSES = new Set<NodeStatus>([
  NodeStatus.starting,
  NodeStatus.stopping,
  NodeStatus.updating,
  NodeStatus.removing,
]);

const reconcileNode = async (node: Node, isRuntimeReady: boolean) => {
  const containerIds = node.runtime?.processIds?.filter(Boolean) ?? [];
  let status = node.status;
  if (containerIds.length === 0) {
    // No container yet: an interrupted first start or a node never started.
    if (TRANSITIONAL_STATUSES.has(status) || status === NodeStatus.running) {
      status = NodeStatus.stopped;
    }
  } else if (!isRuntimeReady) {
    // Podman isn't available, so the container state can't be known.
    if (status !== NodeStatus.stopped) status = NodeStatus.unknown;
  } else {
    try {
      const details = await inspectNodeContainer(node);
      status = details.running ? NodeStatus.running : NodeStatus.stopped;
    } catch (err) {
      // Podman is running, so the container no longer exists.
      logger.info(`No container found for node ${node.id}. ${err}`);
      status = NodeStatus.stopped;
    }
  }

  const current = nodeStore.getNode(node.id);
  if (!current || isNodeOperationPending(node.id)) return;
  current.status = status;
  const bundled = getNodeLibrary()?.[current.spec.specId];
  // A saved image and its flags must move together. In particular a
  // thorax/erigon 2.x installation cannot consume erigontech's 3.x flags.
  if (
    bundled &&
    (bundled.execution as DockerExecution).imageName ===
      (current.spec.execution as DockerExecution).imageName
  ) {
    compareSpecsAndUpdate(current, bundled.configTranslation);
  }
  nodeStore.updateNode(current);
};

/**
 * Updates each node's status from its container. A node that can't be
 * inspected doesn't stop the others from being reconciled.
 */
export const reconcileNodes = async (isRuntimeReady: boolean) => {
  for (const node of nodeStore.getNodes()) {
    if (!node || !isDockerNode(node) || isNodeOperationPending(node.id)) {
      continue;
    }
    try {
      await reconcileNode(node, isRuntimeReady);
    } catch (err) {
      logger.error(`Unable to reconcile node ${node.id}`, err);
    }
  }
};

export const onExit = () => {
  onExitContainerMonitoring();
};

// logger.info(
//   `process.env.NN_AUTOSTART_NODE: ${process.env.NN_AUTOSTART_NODE}`
// );
// if (getIsStartOnLogin() || process.env.NN_AUTOSTART_NODE === 'true') {
//   startGeth();
// }
