import { randomUUID } from 'node:crypto';
import path from 'node:path';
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
import type {
  ConfigTranslationMap,
  ConfigValuesMap,
} from '../common/nodeConfig';

import type { NodeSpecification } from '../common/nodeSpec';
import { NOTIFICATIONS } from './consts/notifications.js';
import {
  assertNodeStorageCanBeDeleted,
  checkAndOrCreateDir,
  createNodeStorage,
  deleteNodeStorageDirectory,
} from './files';
import logger from './logger';
import { setLastRunningTime } from './node/setLastRunningTime';
import { initialize as initNodeLibrary } from './nodeLibraryManager';
import { getCheckForControllerUpdate } from './nodeLibraryManager.js';
import { isNodeOperationPending, withNodeOperations } from './nodeOperations';
import {
  createRunCommand,
  sendLogsToUI as dockerSendLogsToUI,
  stopSendingLogsToUI as dockerStopSendingLogsToUI,
  getContainerDetails,
  initialize as initDocker,
  onExit as onExitDocker,
  startPodmanNode,
  stopPodmanNode,
} from './podman/podman';
import {
  assertPodmanStorageUnused,
  removePodmanNodeForStorage,
} from './podman/removal';
import { checkNodePortsAndNotify } from './ports';
import { getNodeLibrary } from './state/nodeLibrary';
import { getNodePackages } from './state/nodePackages';
import * as nodeStore from './state/nodes';
import { getSetPortHasChanged } from './state/nodes';
import { getNode } from './state/nodes.js';
import { addNotification } from './state/notifications.js';

export const addNode = async (
  nodeSpec: NodeSpecification,
  storageLocation?: string,
  initialConfigFromUser?: ConfigValuesMap,
): Promise<Node> => {
  const id = randomUUID();
  const storage = await createNodeStorage(id, storageLocation);
  const { dataDir } = storage;
  // We really do not want to have conditionals for specific nodes, however,
  //  this is justified as we iterate quickly for funding and prove NN works
  if (nodeSpec.specId === 'hubble') {
    await checkAndOrCreateDir(path.join(dataDir, 'hub'));
    await checkAndOrCreateDir(path.join(dataDir, 'rocks'));
  }
  console.log('adding node with dataDir: ', dataDir);
  console.log(
    'adding node with initialConfigFromUser: ',
    initialConfigFromUser,
  );
  const nodeRuntime: NodeRuntime = {
    ...storage,
    usage: {
      diskGBs: [],
      memoryBytes: [],
      cpuPercent: [],
      syncedBlock: 0,
    },
  };
  const node: Node = createNode({
    id,
    spec: nodeSpec,
    runtime: nodeRuntime,
    initialConfigFromUser,
  });
  nodeStore.addNode(node);

  setTimeout(() => {
    const runningNode = nodeStore.getNodeBySpecId(node.spec.specId);
    if (runningNode?.status === NodeStatus.running) {
      checkNodePortsAndNotify(runningNode);
    }
  }, 600000); // 10 minutes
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
      const dockerNode = node;
      console.log('creating node start command');
      // startPodmanNode(dockerNode);
      const startCommand = `podman ${createRunCommand(dockerNode)}`;
      console.log('created node start command', startCommand);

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
  }
};

/** Caller must hold this node's operation lock. */
export const startNodeUnlocked = async (nodeId: NodeId): Promise<Node> => {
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
  node.status = NodeStatus.starting;
  node.lastStartedTimestampMs = Date.now();
  node.stoppedBy = undefined;
  nodeStore.updateNode(node);

  try {
    if (!isDockerNode(node)) {
      throw new Error('KindNode can only start nodes that run in Podman.');
    }
    const containerIds = await startPodmanNode(node);
    // startPodmanNode persists initialization progress, so continue from the
    // stored record rather than the copy read before starting.
    const startedNode = nodeStore.getNode(nodeId) ?? node;
    startedNode.runtime.processIds = containerIds;
    startedNode.status = NodeStatus.running;
    startedNode.stoppedBy = undefined;
    startedNode.lastError = undefined;
    nodeStore.updateNode(startedNode);
    setLastRunningTime(nodeId, 'nodeService');
    if (getSetPortHasChanged(startedNode)) checkNodePortsAndNotify(startedNode);
    return nodeStore.getNode(nodeId) ?? startedNode;
  } catch (err) {
    logger.error(err);
    const failedNode = nodeStore.getNode(nodeId) ?? node;
    failedNode.status = NodeStatus.errorStarting;
    failedNode.lastError = createOperationError('start', err);
    nodeStore.updateNode(failedNode);
    throw new Error(
      `${node.spec.displayName} could not start. ${getErrorMessage(err)}`,
      { cause: err },
    );
  }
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
  }
};

/** Caller must hold this node's operation lock. */
export const stopNodeUnlocked = async (
  nodeId: NodeId,
  stoppedBy: NodeStoppedBy,
): Promise<Node> => {
  const node = nodeStore.getNode(nodeId);
  if (!node) throw new Error(`Unable to stop node ${nodeId}. Node not found.`);
  if (node.status === NodeStatus.stopped) {
    // Already stopped: only record who wants it to stay stopped.
    node.stoppedBy = stoppedBy;
    nodeStore.updateNode(node);
    return node;
  }

  logger.info(`Stopping node ${JSON.stringify(node)}`);
  node.status = NodeStatus.stopping;
  node.lastStoppedTimestampMs = Date.now();
  node.stoppedBy = stoppedBy;
  nodeStore.updateNode(node);

  try {
    if (!isDockerNode(node)) {
      throw new Error('KindNode can only stop nodes that run in Podman.');
    }
    await stopPodmanNode(node);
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

export const resetNodeConfig = (nodeId: NodeId) => {
  const existingNode = nodeStore.getNode(nodeId);

  existingNode.config.configValuesMap = existingNode.spec.execution.input
    ?.defaultConfig as ConfigValuesMap;

  nodeStore.updateNode(existingNode);
};

export type RemovalOptions = {
  isDeleteStorage: boolean;
  expectedStoragePaths?: string[];
};

type StorageRecord = Pick<Node, 'id' | 'runtime'>;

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
  const packages = getNodePackages().filter(Boolean);
  const nodes = nodeStore.getNodes().filter(Boolean);
  const nodeIds = new Set(nodes.map(({ id }) => id));
  const storedServices = packages.flatMap(({ services }) =>
    services.flatMap(({ node }) =>
      node && !nodeIds.has(node.id) ? [node] : [],
    ),
  );
  return [...nodes, ...packages, ...storedServices]
    .filter(({ id }) => id !== ownerId)
    .map(({ runtime }) => runtime.dataDir);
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
        throw new Error('Another node references the same Podman container.');
      }
      await removePodmanNodeForStorage(node);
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
    await prepareNodeForRemoval(node);
    if (options.isDeleteStorage) {
      if (isDockerNode(node))
        await assertPodmanStorageUnused([node.runtime.dataDir]);
      await deleteOwnedStorage(node);
    }
    return nodeStore.removeNode(nodeId);
  });
};

export const stopSendingNodeLogs = (nodeId?: NodeId) => {
  if (nodeId === undefined) {
    dockerStopSendingLogsToUI();
    return;
  }
  const node = nodeStore.getNode(nodeId);
  if (isDockerNode(node)) {
    dockerStopSendingLogsToUI();
  }
};

export const sendNodeLogs = (nodeId: NodeId) => {
  const node = nodeStore.getNode(nodeId);
  if (isDockerNode(node)) {
    dockerSendLogsToUI(node);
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
export const applyNodeUpdate = (nodeId: NodeId): Promise<boolean> =>
  withNodeOperations([nodeId], () => applyNodeUpdateUnlocked(nodeId));

const applyNodeUpdateUnlocked = async (nodeId: NodeId): Promise<boolean> => {
  // todo: could put this check after stopping?
  const newSpec = await getCheckForControllerUpdate(nodeId);
  let node = getNode(nodeId);
  if (newSpec === undefined) {
    logger.error('Unable to update node. No newer controller found.');
    addNotification(
      NOTIFICATIONS.WARNING.CLIENT_UPDATE_ERROR,
      node.spec.displayName,
    );
    return false;
  }
  const isRunningBeforeUpdate = node.status === NodeStatus.running;
  if (node.status !== NodeStatus.stopped) {
    try {
      await stopNodeUnlocked(nodeId, NodeStoppedBy.nodeUpdate);
    } catch (error) {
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

  // This should always be run before calcNewControllerConfig
  injectDefaultControllerConfig(newSpec);

  // Get the new config - removes unsupported config values, etc.
  const newConfigValuesMap = calcNewControllerConfig(
    newSpec,
    node.config.configValuesMap,
  );
  node.config.configValuesMap = newConfigValuesMap;
  node.spec = newSpec;
  node.updateAvailable = false;
  if (!isRunningBeforeUpdate) {
    node.status = NodeStatus.stopped;
  }
  nodeStore.updateNode(node);

  // Successful update notification
  addNotification(
    NOTIFICATIONS.COMPLETED.CLIENT_UPDATED,
    node.spec.displayName,
  );

  if (isRunningBeforeUpdate) {
    await startNodeUnlocked(nodeId);
  }

  return true;
};

/**
 * Called on app launch.
 * Check's node processes and updates internal KindNode records.
 */
export const initialize = async () => {
  initDocker();
  initNodeLibrary();
  const nodeLibrary = getNodeLibrary();

  // get all nodes
  const nodes = nodeStore.getNodes();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (isDockerNode(node) && !isNodeOperationPending(node.id)) {
      const dockerNode = node;
      if (Array.isArray(dockerNode?.runtime?.processIds)) {
        try {
          const containerDetails = await getContainerDetails(
            dockerNode.runtime.processIds,
          );
          if (!nodeStore.getNode(node.id) || isNodeOperationPending(node.id))
            continue;
          // console.log(
          //   'NodeManager.initialize containerDetails: ',
          //   containerDetails,
          // );
          // {..."State": {
          //     "Status": "exited",
          //     "Running": false,
          //     "Paused": false,
          //     "Restarting": false,
          //     "OOMKilled": false,
          //     "Dead": false,
          //     "Pid": 0,
          //     "ExitCode": 0,
          //     "Error": "",
          //     "StartedAt": "2022-05-03T00:03:29.261322736Z",
          //     "FinishedAt": "2022-05-03T00:04:03.188681812Z"
          // },
          if (containerDetails?.State?.Running) {
            node.status = NodeStatus.running;
            // console.log('checkNode: running', node);
          } else {
            node.status = NodeStatus.stopped;
            // console.log('checkNode: stoppeds', node);
          }
          compareSpecsAndUpdate(
            node,
            nodeLibrary[node.spec.specId].configTranslation,
          );
          nodeStore.updateNode(node);
        } catch (err) {
          if (!nodeStore.getNode(node.id) || isNodeOperationPending(node.id))
            continue;
          // Podman is likely stopped
          // console.error(`Podman found no container for nodeId ${node.id}`);
          node.status = NodeStatus.stopped;
          nodeStore.updateNode(node);
        }
      } else {
        throw new Error(`No containerIds found for nodeId ${node.id}`);
      }
    }
  }
};

export const onExit = () => {
  onExitDocker();
};

// logger.info(
//   `process.env.NN_AUTOSTART_NODE: ${process.env.NN_AUTOSTART_NODE}`
// );
// if (getIsStartOnLogin() || process.env.NN_AUTOSTART_NODE === 'true') {
//   startGeth();
// }
