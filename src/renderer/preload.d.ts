import type { RuntimeChange, RuntimeState } from '../common/health';
import type Node from '../common/node';
import type {
  NodeId,
  NodePackage,
  RemovalOptions,
  UserNodePackages,
  UserNodes,
} from '../common/node';
import type { ConfigValuesMap } from '../common/nodeConfig';

import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../common/nodeSpec';
import type { CheckStorageDetails } from '../main/files';
import type { FailSystemRequirementsData } from '../main/minSystemRequirement';
import type { AddNodePackageNodeService } from '../main/nodePackageManager';
import type { PodmanDetails } from '../main/podman/details';
import type { Benchmark } from '../main/state/benchmark';
import type {
  NodeLibrary,
  NodePackageLibrary,
} from '../main/state/nodeLibrary';
import type { Settings, ThemeSetting } from '../main/state/settings';
import type { SystemData } from '../main/systemInfo';

// Since we are using Chrome only in Electron and this is not a web standard yet,
//  we extend window.performance to include Chrome's memory stats
interface Performance extends Performance {
  memory?: {
    /** The maximum size of the heap, in bytes, that is available to the context. */
    jsHeapSizeLimit: number;
    /** The total allocated heap size, in bytes. */
    totalJSHeapSize: number;
    /** The currently active segment of JS heap, in bytes. */
    usedJSHeapSize: number;
  };
}

declare module './*.js?url' {
  const value: string;
  export = value;
}

declare module '/*.png' {
  const value: any;
  export = value;
}

declare global {
  interface Window {
    electron: {
      ipcRenderer: {
        /** Returns a function that removes this subscription. */
        on(channel: string, func: (...args: any[]) => void): () => void;
        once(channel: string, func: (...args: any[]) => void): void;
        removeListener(
          channel: string,
          listener: (...args: any[]) => void,
        ): void;
        removeAllListeners(channel: string): void;
      };
      getSystemFreeDiskSpace(): number;
      getSystemDiskSize(): number;
      getDebugInfo(): any;
      getRendererProcessUsage(): any;
      getMainProcessUsage(): any;
      checkSystemHardware(): string[];
      getSystemInfo(): SystemData;
      getBenchmarks(): Benchmark[];
      runBenchmark(): Benchmark;
      getFailSystemRequirements(): Promise<FailSystemRequirementsData>;
      closeApp(): void;

      // Multi-node
      getNodes(): Node[];
      getUserNodes(): UserNodes;
      getUserNodePackages(): UserNodePackages;
      startNodePackage(nodeId: NodeId): Promise<NodePackage>;
      stopNodePackage(nodeId: NodeId): Promise<NodePackage>;
      removeNodePackage(
        nodeId: NodeId,
        options: RemovalOptions,
      ): Promise<NodePackage>;
      addNodePackage(
        nodeSpec: NodePackageSpecification,
        services: AddNodePackageNodeService[],
        settings: {
          storageLocation?: string;
          configValues?: ConfigValuesMap;
        },
      ): Promise<{ node: NodePackage }>;
      addNode(nodeSpec: NodeSpecification, storageLocation?: string): Node;
      updateNode(nodeId: NodeId, propertiesToUpdate: any): Promise<Node>;
      removeNode(nodeId: NodeId, options: RemovalOptions): Promise<Node>;
      startNode(nodeId: NodeId): Promise<Node>;
      getNodeStartCommand(nodeId: NodeId): string;
      stopNode(nodeId: NodeId): Promise<Node>;
      openDialogForStorageLocation(): CheckStorageDetails;
      getRuntime(): Promise<RuntimeState>;
      /** Moves sync milestones from local storage. Returns imported keys. */
      importLegacySyncHistory(entries: [string, string][]): Promise<string[]>;
      onRuntimeChange(listener: (change: RuntimeChange) => void): () => void;
      resetNodeConfig(nodeId: NodeId): boolean;
      sendNodeLogs(nodeId: NodeId): void;
      stopSendingNodeLogs(nodeId?: NodeId): void;

      // Default Node storage location
      getNodesDefaultStorageLocation(): CheckStorageDetails;

      // Node library
      getNodeLibrary(): NodeLibrary;
      getNodePackageLibrary(): NodePackageLibrary;
      getCheckForControllerUpdate(
        nodeId: NodeId,
      ): NodeSpecification | undefined;
      applyNodeUpdate(nodeId: NodeId): Promise<boolean | 'configured'>;

      // Podman
      getIsPodmanInstalled(): boolean;
      installPodman(): any;
      getIsPodmanRunning(): true;
      getPodmanDetails(): PodmanDetails;
      startPodman(): any;
      updatePodman(): any;

      // Settings
      getSetHasSeenSplashscreen(hasSeen?: boolean): boolean;
      getSetHasSeenAlphaModal(hasSeen?: boolean): boolean;
      getSettings(): Settings;
      setLanguage(languageCode: string): void;
      setNativeThemeSetting(theme: ThemeSetting): void;
      setThemeSetting(theme: ThemeSetting): void;
      setIsOpenOnStartup(isOpenOnStartup: boolean): void;
      getSetIsNotificationsEnabled(isNotificationsEnabled?: boolean): void;
      getSetIsPreReleaseUpdatesEnabled(
        isPreReleaseUpdatesEnabled?: boolean,
      ): void;
      getSetIsDeveloperModeEnabled(isDeveloperModeEnabled?: boolean): void;

      // Notifications
      getNotifications(): any;
      removeNotifications(): void;
      markAllAsRead(): void;
    };

    performance: Performance;
  }
}
