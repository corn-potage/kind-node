import { v4 as uuidv4 } from 'uuid';
import { type ConfigValuesMap, getConfigString } from './nodeConfig';
import type {
  ExecutionTypes,
  NodePackageSpecification,
  NodeSpecification,
  DockerExecution as PodmanExecution,
} from './nodeSpec';

export type NodeId = string;

export enum NodeStatus {
  created = 'created',
  initializing = 'initializing',
  checkingForUpdates = 'checkingForUpdates',
  downloading = 'downloading',
  downloaded = 'downloaded',
  errorDownloading = 'error downloading',
  extracting = 'extracting',
  readyToStart = 'ready to start',
  starting = 'starting',
  running = 'running',
  stopping = 'stopping',
  stopped = 'stopped',
  removing = 'removing',
  errorRunning = 'error running',
  errorStarting = 'error starting',
  errorStopping = 'error stopping',
  unknown = 'unknown',
  error = 'error',
  updating = 'updating',
}

export enum NodeStoppedBy {
  user = 'user',
  shutdown = 'shutdown',
  podmanUpdate = 'podmanUpdate',
  nodeUpdate = 'nodeUpdate',
}

export type NodeOperation = 'start' | 'stop' | 'initialize' | 'run';

/**
 * The most recent failure of a lifecycle operation, kept until the same
 * node or package next starts or stops successfully.
 */
export type NodeOperationError = {
  operation: NodeOperation;
  message: string;
  timestampMs: number;
  /** The package service that failed, for node package errors */
  serviceId?: string;
};

export type NodeConfig = {
  executionType?: ExecutionTypes;
  configValuesMap: ConfigValuesMap;
};

export type MetricData = {
  x: number;
  y: number;
};
export type MetricMap = Record<string, MetricData>;
/** A container image a client ran, by ID so a moved tag can't change it. */
export type ImageRecord = {
  reference: string;
  id: string;
  /** The client version, from the image labels or tag, if known. */
  version?: string;
};

/**
 * A change of client version, kept on the client's record until the new
 * version passes its health checks. `from` is what KindNode restores if the
 * new version fails and the old one can safely open the data.
 */
export type ClientUpgrade = {
  from: Partial<ImageRecord> & {
    specVersion: string;
    /** The previous spec and settings, for updates that changed them. */
    spec?: NodeSpecification;
    configValuesMap?: ConfigValuesMap;
  };
  to: Partial<ImageRecord> & { specVersion: string };
  startedAtMs: number;
  /**
   * The new version was started with the data mounted, so it may have
   * changed the data. Saved before the container starts.
   */
  ran: boolean;
  /** An intervening, unverified image may have migrated the database. */
  rollbackBlocked?: boolean;
  /** Set when the new version failed and needs the person's attention. */
  failure?: { message: string; timestampMs: number };
  /** When the person was told the checks are taking long. */
  noticeTimestampMs?: number;
};

/**
 * @property processIds is either containerIds or childProcessIds
 */
export type NodeRuntime = {
  build?: string;
  // execPath?: string;
  dataDir: string;
  storageOwnership?: {
    parentPath: string;
    parentInode: string;
    directoryInode: string;
  };
  processIds?: string[];
  /** All one-time setup has completed. */
  initialized?: boolean;
  /** One-time setup stages, each recorded only after it succeeds. */
  initCommandCompleted?: boolean;
  portsAssigned?: boolean;
  networkPolicyRestartPending?: boolean;
  /** A stopped client's new configuration still needs a live pair check. */
  pendingHealthCheck?: boolean;
  /** The image of the client's last start. */
  image?: ImageRecord;
  /** The newest client version known to have opened this node's data. */
  dataVersion?: string;
  /**
   * Run this image ID instead of the spec's tag, after going back to a
   * previous version. Cleared when the client is updated again.
   */
  pinnedImageId?: string;
  /** A version change waiting for the new version to pass its checks. */
  upgrade?: ClientUpgrade;
  usage: {
    diskGBs: MetricData[] | [];
    memoryBytes: MetricData[] | [];
    cpuPercent: MetricData[] | [];
    syncedBlock: number;
  };
};

type Node = {
  id: NodeId;
  spec: NodeSpecification;
  config: NodeConfig;
  runtime: NodeRuntime;
  status: NodeStatus;
  /**
   * Timestamp the node was first created, UTC milliseconds
   */
  createdTimestampMs: number;
  lastRunningTimestampMs?: number;
  lastStartedTimestampMs?: number;
  lastStoppedTimestampMs?: number;
  stoppedBy?: NodeStoppedBy;
  updateAvailable?: boolean;
  lastError?: NodeOperationError;
};
type NodeMap = Record<string, Node>;
export type UserNodes = {
  nodes: NodeMap;
  nodeIds: string[];
};
/**
 * A client of a node package, by reference. The client's record lives in
 * the user's nodes (`userNodes`), which is the only source of its current
 * state; resolve it with the selectors in `nodeSelectors.ts`. The reference
 * keeps the `node.id` shape older versions read.
 */
/** Pairs a client spec and its first settings with a package service. */
export type AddNodePackageNodeService = {
  serviceId: string;
  serviceName: string;
  spec: NodeSpecification;
  initialConfigValues?: ConfigValuesMap;
};

export type NodeService = {
  serviceId: string;
  serviceName: string;
  node: { id: NodeId };
};
export type NodePackage = {
  id: NodeId;
  services: NodeService[];
  spec: NodePackageSpecification;
  config: NodeConfig;
  runtime: NodeRuntime;
  status: NodeStatus;
  /**
   * Timestamp the node was first created, UTC milliseconds
   */
  createdTimestampMs: number;
  /**
   * When the Node Package was most recently detected as running properly.
   * Definition: "running properly" means the node was running for at least 30 seconds
   */
  lastRunningTimestampMs?: number;
  /**
   * When the Node Package was most recently started.
   * (Does not indicate that it successfully started, see lastRunningTimestampMs)
   */
  lastStartedTimestampMs?: number;
  /**
   * When the Node Package was most recently stopped.
   */
  lastStoppedTimestampMs?: number;
  /**
   * Sets what stopped the Node Package.
   * Examples: 'shutdown', 'user', 'crash', or undefined if the node is running
   */
  stoppedBy?: NodeStoppedBy;
  lastError?: NodeOperationError;
};
export type NodePackageMap = Record<string, NodePackage>;

export type UserNodePackages = {
  nodes: NodePackageMap;
  nodeIds: string[];
};

export const isDockerNode = (node: Node) => {
  // config takes priority, then default type, then the first option
  if (node.config?.executionType) {
    return node.config?.executionType === 'docker';
  }
  if (node.spec.execution.defaultExecutionType) {
    return node.spec.execution.defaultExecutionType === 'docker';
  }
  return node.spec.execution.executionTypes[0] === 'docker';
};
export const isBinaryNode = (node: Node) => {
  // config takes priority, then default type, then the first option
  if (node.config?.executionType) {
    return node.config?.executionType === 'binary';
  }
  if (node.spec.execution.defaultExecutionType) {
    return node.spec.execution.defaultExecutionType === 'binary';
  }
  return node.spec.execution.executionTypes[0] === 'binary';
};
export const getSpecDefaultConfig = (
  spec: NodeSpecification,
  syncMode?: string,
): ConfigValuesMap => {
  const baseDefaults: ConfigValuesMap = spec.execution?.input?.defaultConfig
    ? { ...spec.execution.input.defaultConfig }
    : {};
  const effectiveSyncMode =
    syncMode ?? getConfigString(baseDefaults, 'syncMode');
  const modeDefaults = effectiveSyncMode
    ? spec.execution?.input?.defaultConfigBySyncMode?.[effectiveSyncMode]
    : undefined;
  return modeDefaults ? { ...baseDefaults, ...modeDefaults } : baseDefaults;
};

export const getSyncModeDependentConfigKeys = (
  spec: NodeSpecification,
): string[] => {
  const bySyncMode = spec.execution?.input?.defaultConfigBySyncMode;
  if (!bySyncMode) return [];
  const keys = new Set<string>();
  for (const modeConfig of Object.values(bySyncMode)) {
    for (const key of Object.keys(modeConfig)) {
      keys.add(key);
    }
  }
  return [...keys];
};

export const createNode = (input: {
  id?: NodeId;
  spec: NodeSpecification;
  runtime: NodeRuntime;
  initialConfigFromUser?: ConfigValuesMap;
}): Node => {
  const chosenSyncMode = getConfigString(
    input.initialConfigFromUser,
    'syncMode',
  );
  const initialConfigValues: ConfigValuesMap = getSpecDefaultConfig(
    input.spec,
    chosenSyncMode,
  );

  // initial config from user overrides default config (skip undefined so cleared draft keys don't clobber defaults)
  if (input.initialConfigFromUser) {
    for (const [key, value] of Object.entries(input.initialConfigFromUser)) {
      if (value !== undefined) {
        initialConfigValues[key] = value;
      }
    }
  }

  // The data directory is default set to the KindNode nodes directory
  //  Config in the node spec can override this.
  if (input.runtime.storageOwnership || !initialConfigValues.dataDir) {
    initialConfigValues.dataDir = input.runtime.dataDir;
  }

  const node: Node = {
    id: input.id ?? uuidv4(),
    spec: input.spec,
    config: { configValuesMap: initialConfigValues },
    runtime: input.runtime,
    status: NodeStatus.created,
    createdTimestampMs: Date.now(),
  };
  return node;
};
export const createNodePackage = (input: {
  id?: NodeId;
  spec: NodePackageSpecification;
  runtime: NodeRuntime;
  initialConfigFromUser?: ConfigValuesMap;
}): NodePackage => {
  let initialConfigValues: ConfigValuesMap = {};
  if (input.spec.execution?.input?.defaultConfig) {
    initialConfigValues = { ...input.spec.execution.input.defaultConfig };
  }

  // initial config from user overrides default config
  if (input.initialConfigFromUser) {
    initialConfigValues = {
      ...initialConfigValues,
      ...input.initialConfigFromUser,
    };
  }

  // The data directory is default set to the KindNode nodes directory
  //  Config in the node spec can override this.
  if (input.runtime.storageOwnership || !initialConfigValues.dataDir) {
    initialConfigValues.dataDir = input.runtime.dataDir;
  }

  const nodePackage: NodePackage = {
    id: input.id ?? uuidv4(),
    spec: input.spec,
    services: [],
    config: { configValuesMap: initialConfigValues },
    runtime: input.runtime,
    status: NodeStatus.created,
    createdTimestampMs: Date.now(),
  };
  return nodePackage;
};

/**
 * This naming convention supports a user running two of the same nodes,
 * while still being human-readable.
 * Returns just the specId for backwards compatibility.
 * @param node
 * @returns the spec ID with the node ID for managed storage, or the legacy name
 */
export const getContainerName = (node: Node): string => {
  const specId = node.spec.specId;
  if (node.runtime.storageOwnership) return `${specId}-${node.id}`;
  return node.createdTimestampMs
    ? `${specId}-${node.createdTimestampMs}`
    : specId;
};

/**
 * @param node a node that runs with a container
 * @returns imageTag set by user, spec, or latest if not set
 */
export const getImageTag = (
  node: Node,
  architecture = process.arch,
): string => {
  const { execution } = node.spec;
  const { imageName, defaultImageTag } = execution as PodmanExecution;

  let imageTag = 'latest';

  // backwards compatible with old spec files which include image tags in the names
  //   : matches the colon character.
  // \S matches any non-whitespace character.
  // + indicates one or more of the preceding character (non-whitespace characters in this case).
  // $ asserts the position at the end of the string.
  const imageNameEndsWithTagRegex = /:\S+$/;
  if (imageNameEndsWithTagRegex.test(imageName)) {
    imageTag = '';
  } else if (getConfigString(node.config.configValuesMap, 'serviceVersion')) {
    imageTag = getConfigString(node.config.configValuesMap, 'serviceVersion');
  } else if (defaultImageTag) {
    // defaultImageTag is set in node.spec.execution
    imageTag = defaultImageTag;
  }
  // Saved thorax specs predate Erigon's multi-architecture images.
  if (imageTag && /(?:^|\/)thorax\/erigon$/u.test(imageName)) {
    imageTag += architecture === 'x64' ? '-amd64' : '-arm64';
  }
  return imageTag;
};

export default Node;

/** Renderer confirmation must accompany every request to delete storage. */
export type RemovalOptions =
  | { isDeleteStorage: false }
  | { isDeleteStorage: true; expectedStoragePaths: string[] };
