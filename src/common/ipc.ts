/**
 * The contract between the main process and the UI. The main process
 * registers a handler for each call in MainApi, the preload script exposes
 * each one as window.electron, and the UI calls them with these types. The
 * main process still validates every argument, since a page can send
 * anything.
 */
import type { RuntimeChange, RuntimeState } from './health';
import type Node from './node';
import type {
  AddNodePackageNodeService,
  NodeId,
  NodePackage,
  RemovalOptions,
  UserNodePackages,
  UserNodes,
} from './node';
import type { ConfigValuesMap } from './nodeConfig';
import type {
  NodeLibrary,
  NodePackageLibrary,
  NodePackageSpecification,
  NodeSpecification,
} from './nodeSpec';
import type { Settings, ThemeSetting } from './settings';
import type {
  Benchmark,
  CheckStorageDetails,
  DebugInfo,
  FailSystemRequirementsData,
  FileDownloadProgress,
  LogWithMetadata,
  PodmanDetails,
  PodmanInstallMessage,
  ProcessUsage,
  StoredNotification,
  SystemData,
} from './system';

/** Podman install, start and update report success or an error. */
export type PodmanActionResult = boolean | { error?: string } | undefined;

export const podmanActionSucceeded = (result: PodmanActionResult) =>
  !!result && !(typeof result === 'object' && result.error);

export type AddNodePackageSettings = {
  storageLocation?: string;
  configValues?: ConfigValuesMap;
};

/** The only node change the UI can ask for: its settings. */
export type NodeSettingsUpdate = {
  config: { configValuesMap: ConfigValuesMap };
};

/** Calls from the UI to the main process, by channel. */
export interface MainApi {
  getRuntime(): RuntimeState;
  /** Moves sync milestones from local storage. Returns the imported keys. */
  importLegacySyncHistory(entries: [string, string][]): string[];
  getSystemFreeDiskSpace(): number;
  getSystemDiskSize(): number;
  getDebugInfo(): DebugInfo;
  getMainProcessUsage(): ProcessUsage;
  checkSystemHardware(): string[];
  getSystemInfo(): SystemData;
  getBenchmarks(): Benchmark[];
  runBenchmark(): Benchmark;
  getFailSystemRequirements(): FailSystemRequirementsData;
  closeApp(): void;

  getNodes(): Node[];
  getUserNodes(): UserNodes;
  getUserNodePackages(): UserNodePackages;
  startNodePackage(packageId: NodeId): NodePackage;
  stopNodePackage(packageId: NodeId): NodePackage;
  removeNodePackage(packageId: NodeId, options: RemovalOptions): NodePackage;
  addNodePackage(
    packageSpec: NodePackageSpecification,
    services: AddNodePackageNodeService[],
    settings: AddNodePackageSettings,
  ): { node: NodePackage };
  addNode(nodeSpec: NodeSpecification, storageLocation?: string): Node;
  updateNode(nodeId: NodeId, update: NodeSettingsUpdate): Node;
  removeNode(nodeId: NodeId, options: RemovalOptions): Node;
  startNode(nodeId: NodeId): Node;
  getNodeStartCommand(nodeId: NodeId): string;
  stopNode(nodeId: NodeId): Node;
  /** Undefined when the person cancels the dialog. */
  openDialogForStorageLocation(): CheckStorageDetails | undefined;
  resetNodeConfig(nodeId: NodeId): void;
  sendNodeLogs(nodeId: NodeId): void;
  stopSendingNodeLogs(nodeId?: NodeId): void;
  getNodesDefaultStorageLocation(): CheckStorageDetails;

  getNodeLibrary(): NodeLibrary;
  getNodePackageLibrary(): NodePackageLibrary;
  getCheckForControllerUpdate(nodeId: NodeId): NodeSpecification | undefined;
  /** 'configured' when the new version is checked once its pair is running. */
  applyNodeUpdate(nodeId: NodeId): boolean | 'configured';

  getIsPodmanInstalled(): boolean;
  installPodman(): PodmanActionResult;
  getIsPodmanRunning(): boolean;
  getPodmanDetails(): PodmanDetails;
  startPodman(): PodmanActionResult;
  updatePodman(): PodmanActionResult;

  getSetHasSeenSplashscreen(hasSeen?: boolean): boolean;
  getSetHasSeenAlphaModal(hasSeen?: boolean): boolean;
  getSettings(): Settings;
  setLanguage(languageCode: string): void;
  setNativeThemeSetting(theme: ThemeSetting): void;
  setThemeSetting(theme: ThemeSetting): void;
  setIsOpenOnStartup(isOpenOnStartup: boolean): void;
  getSetIsNotificationsEnabled(enabled?: boolean): boolean;
  getSetIsPreReleaseUpdatesEnabled(enabled?: boolean): boolean;
  getSetIsDeveloperModeEnabled(enabled?: boolean): boolean;

  getNotifications(): StoredNotification[];
  removeNotifications(): void;
  markAllAsRead(): void;
}

export type MainChannel = keyof MainApi;
export type MainResult<C extends MainChannel> = Awaited<ReturnType<MainApi[C]>>;

/**
 * Every call channel. A record, so the compiler checks that it lists each
 * channel of MainApi and nothing else.
 */
const MAIN_CHANNEL_SET: Record<MainChannel, true> = {
  getRuntime: true,
  importLegacySyncHistory: true,
  getSystemFreeDiskSpace: true,
  getSystemDiskSize: true,
  getDebugInfo: true,
  getMainProcessUsage: true,
  checkSystemHardware: true,
  getSystemInfo: true,
  getBenchmarks: true,
  runBenchmark: true,
  getFailSystemRequirements: true,
  closeApp: true,
  getNodes: true,
  getUserNodes: true,
  getUserNodePackages: true,
  startNodePackage: true,
  stopNodePackage: true,
  removeNodePackage: true,
  addNodePackage: true,
  addNode: true,
  updateNode: true,
  removeNode: true,
  startNode: true,
  getNodeStartCommand: true,
  stopNode: true,
  openDialogForStorageLocation: true,
  resetNodeConfig: true,
  sendNodeLogs: true,
  stopSendingNodeLogs: true,
  getNodesDefaultStorageLocation: true,
  getNodeLibrary: true,
  getNodePackageLibrary: true,
  getCheckForControllerUpdate: true,
  applyNodeUpdate: true,
  getIsPodmanInstalled: true,
  installPodman: true,
  getIsPodmanRunning: true,
  getPodmanDetails: true,
  startPodman: true,
  updatePodman: true,
  getSetHasSeenSplashscreen: true,
  getSetHasSeenAlphaModal: true,
  getSettings: true,
  setLanguage: true,
  setNativeThemeSetting: true,
  setThemeSetting: true,
  setIsOpenOnStartup: true,
  getSetIsNotificationsEnabled: true,
  getSetIsPreReleaseUpdatesEnabled: true,
  getSetIsDeveloperModeEnabled: true,
  getNotifications: true,
  removeNotifications: true,
  markAllAsRead: true,
};
export const MAIN_CHANNELS = Object.keys(MAIN_CHANNEL_SET) as MainChannel[];

/** Messages from the main process to the UI: channel to listener arguments. */
export interface RendererEvents {
  runtime: [change: RuntimeChange];
  userNodes: [userNodes: UserNodes];
  userNodePackages: [userNodePackages: UserNodePackages];
  nodeLogs: [log: LogWithMetadata];
  podman: [progress: FileDownloadProgress];
  podmanInstall: [message: PodmanInstallMessage];
  openPodmanModal: [];
  openNodePackageScreen: [packageId: NodeId];
  theme: [];
  notifications: [];
}

export type RendererChannel = keyof RendererEvents;
export type RendererListener<C extends RendererChannel> = (
  ...args: RendererEvents[C]
) => void;

export const CHANNELS: { readonly [C in RendererChannel]: C } = {
  runtime: 'runtime',
  userNodes: 'userNodes',
  userNodePackages: 'userNodePackages',
  nodeLogs: 'nodeLogs',
  podman: 'podman',
  podmanInstall: 'podmanInstall',
  openPodmanModal: 'openPodmanModal',
  openNodePackageScreen: 'openNodePackageScreen',
  theme: 'theme',
  notifications: 'notifications',
};
export const RENDERER_CHANNELS = Object.keys(CHANNELS) as RendererChannel[];

export const isRendererChannel = (
  channel: unknown,
): channel is RendererChannel =>
  typeof channel === 'string' &&
  (RENDERER_CHANNELS as string[]).includes(channel);

/** window.electron, as the preload script exposes it. */
export type RendererApi = {
  [C in MainChannel]: (
    ...args: Parameters<MainApi[C]>
  ) => Promise<MainResult<C>>;
} & {
  ipcRenderer: {
    /** Returns a function that removes exactly this subscription. */
    on<C extends RendererChannel>(
      channel: C,
      listener: RendererListener<C>,
    ): () => void;
    removeListener<C extends RendererChannel>(
      channel: C,
      listener: RendererListener<C>,
    ): void;
    removeAllListeners(channel: RendererChannel): void;
  };
  onRuntimeChange(listener: (change: RuntimeChange) => void): () => void;
  getRendererProcessUsage(): Promise<ProcessUsage>;
};
