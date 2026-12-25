import { type IpcRendererEvent, contextBridge, ipcRenderer } from 'electron';

import type { NodeId, RemovalOptions } from '../common/node';
import type { ConfigValuesMap } from '../common/nodeConfig';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../common/nodeSpec';
import { CHANNELS_ARRAY } from './messenger';
import type { AddNodePackageNodeService } from './nodePackageManager';
import type { ThemeSetting } from './state/settings';

type Listener = (...args: any[]) => void;
type IpcListener = (event: IpcRendererEvent, ...args: any[]) => void;

/** The wrapped listeners registered for each renderer listener, by channel. */
const registeredListeners = new Map<string, Map<Listener, IpcListener[]>>();

const forget = (channel: string, func: Listener, wrapped: IpcListener) => {
  const byListener = registeredListeners.get(channel);
  const wrappers = byListener?.get(func)?.filter((w) => w !== wrapped);
  if (!byListener) return;
  if (wrappers?.length) byListener.set(func, wrappers);
  else byListener.delete(func);
};

contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    /**
     * Listens on a main-to-renderer channel. Returns a function that removes
     * exactly this subscription; prefer it to removeListener.
     */
    on(channel: string, func: Listener) {
      if (!CHANNELS_ARRAY.includes(channel)) {
        console.error('IPC message not on a valid channel!');
        return () => {};
      }
      // Deliberately strip event as it includes `sender`
      const wrapped: IpcListener = (_event, ...args) => func(...args);
      ipcRenderer.on(channel, wrapped);
      const byListener = registeredListeners.get(channel) ?? new Map();
      byListener.set(func, [...(byListener.get(func) ?? []), wrapped]);
      registeredListeners.set(channel, byListener);
      let isSubscribed = true;
      return () => {
        if (!isSubscribed) return;
        isSubscribed = false;
        ipcRenderer.removeListener(channel, wrapped);
        forget(channel, func, wrapped);
      };
    },
    removeListener(channel: string, listener: Listener) {
      // Removes the wrappers `on` registered, not the renderer function itself.
      for (const wrapped of registeredListeners.get(channel)?.get(listener) ??
        []) {
        ipcRenderer.removeListener(channel, wrapped);
      }
      registeredListeners.get(channel)?.delete(listener);
    },
    removeAllListeners(channel: string) {
      if (!CHANNELS_ARRAY.includes(channel)) return;
      ipcRenderer.removeAllListeners(channel);
      registeredListeners.delete(channel);
      console.log(`Removed all listeners on ${channel} channel.`);
    },
  },
  updateNodeLastSyncedBlock: (nodeId: NodeId, block: number) =>
    ipcRenderer.invoke('updateNodeLastSyncedBlock', nodeId, block),
  getSystemFreeDiskSpace: () => ipcRenderer.invoke('getSystemFreeDiskSpace'),
  getSystemDiskSize: () => ipcRenderer.invoke('getSystemDiskSize'),
  getDebugInfo: () => ipcRenderer.invoke('getDebugInfo'),
  getStoreValue: (key: string) => ipcRenderer.invoke('getStoreValue', key),

  getGethLogs: () => ipcRenderer.invoke('getGethLogs'),
  getGethErrorLogs: () => ipcRenderer.invoke('getGethErrorLogs'),
  getMainProcessUsage: () => ipcRenderer.invoke('getMainProcessUsage'),
  getRendererProcessUsage: async () => {
    const memory = await process.getProcessMemoryInfo();
    const cpu = await process.getCPUUsage();
    return { memory, cpu };
  },
  checkSystemHardware: () => ipcRenderer.invoke('checkSystemHardware'),
  getSystemInfo: () => ipcRenderer.invoke('getSystemInfo'),
  getBenchmarks: () => ipcRenderer.invoke('getBenchmarks'),
  runBenchmark: () => ipcRenderer.invoke('runBenchmark'),

  getFailSystemRequirements: () =>
    ipcRenderer.invoke('getFailSystemRequirements'),
  closeApp: () => ipcRenderer.invoke('closeApp'),

  // Multi-node
  getNodes: () => ipcRenderer.invoke('getNodes'),
  getUserNodes: () => ipcRenderer.invoke('getUserNodes'),
  getUserNodePackages: () => ipcRenderer.invoke('getUserNodePackages'),
  startNodePackage: (nodeId: NodeId) =>
    ipcRenderer.invoke('startNodePackage', nodeId),
  stopNodePackage: (nodeId: NodeId) =>
    ipcRenderer.invoke('stopNodePackage', nodeId),
  updateNodePackage: (nodeId: NodeId, propertiesToUpdate: any) =>
    ipcRenderer.invoke('updateNodePackage', nodeId, propertiesToUpdate),
  removeNodePackage: (nodeId: NodeId, options: RemovalOptions) =>
    ipcRenderer.invoke('removeNodePackage', nodeId, options),
  addNodePackage: async (
    nodeSpec: NodePackageSpecification,
    services: AddNodePackageNodeService[],
    settings: { storageLocation?: string; configValues?: ConfigValuesMap },
  ) => {
    return ipcRenderer.invoke('addNodePackage', nodeSpec, services, settings);
  },
  addNode: (nodeSpec: NodeSpecification, storageLocation?: string) =>
    ipcRenderer.invoke('addNode', nodeSpec, storageLocation),
  updateNode: (nodeId: NodeId, propertiesToUpdate: any) =>
    ipcRenderer.invoke('updateNode', nodeId, propertiesToUpdate),

  removeNode: (nodeId: NodeId, options: RemovalOptions) =>
    ipcRenderer.invoke('removeNode', nodeId, options),
  startNode: (nodeId: NodeId) => ipcRenderer.invoke('startNode', nodeId),
  getNodeStartCommand: (nodeId: NodeId) => {
    return ipcRenderer.invoke('getNodeStartCommand', nodeId);
  },
  stopNode: (nodeId: NodeId) => ipcRenderer.invoke('stopNode', nodeId),
  openDialogForStorageLocation: () =>
    ipcRenderer.invoke('openDialogForStorageLocation'),
  resetNodeConfig: (nodeId: NodeId) =>
    ipcRenderer.invoke('resetNodeConfig', nodeId),
  sendNodeLogs: (nodeId: NodeId) => {
    ipcRenderer.invoke('sendNodeLogs', nodeId);
  },
  stopSendingNodeLogs: (nodeId?: NodeId) => {
    ipcRenderer.invoke('stopSendingNodeLogs', nodeId);
  },

  // Default Node storage location
  getNodesDefaultStorageLocation: () =>
    ipcRenderer.invoke('getNodesDefaultStorageLocation'),

  // Node library
  getNodeLibrary: () => ipcRenderer.invoke('getNodeLibrary'),
  getNodePackageLibrary: () => ipcRenderer.invoke('getNodePackageLibrary'),
  getCheckForControllerUpdate: (nodeId: NodeId) =>
    ipcRenderer.invoke('getCheckForControllerUpdate', nodeId),
  applyNodeUpdate: (nodeId: NodeId) =>
    ipcRenderer.invoke('applyNodeUpdate', nodeId),

  // Podman
  getIsPodmanInstalled: () => ipcRenderer.invoke('getIsPodmanInstalled'),
  installPodman: () => ipcRenderer.invoke('installPodman'),
  getIsPodmanRunning: () => ipcRenderer.invoke('getIsPodmanRunning'),
  getPodmanDetails: () => ipcRenderer.invoke('getPodmanDetails'),
  startPodman: () => ipcRenderer.invoke('startPodman'),
  updatePodman: () => ipcRenderer.invoke('updatePodman'),

  // Settings
  getSetHasSeenSplashscreen: (hasSeen?: boolean) =>
    ipcRenderer.invoke('getSetHasSeenSplashscreen', hasSeen),
  getSetHasSeenAlphaModal: (hasSeen?: boolean) =>
    ipcRenderer.invoke('getSetHasSeenAlphaModal', hasSeen),
  getSettings: () => ipcRenderer.invoke('getSettings'),
  setLanguage: (languageCode: string) => {
    ipcRenderer.invoke('setLanguage', languageCode);
  },
  setNativeThemeSetting: (theme: ThemeSetting) => {
    ipcRenderer.invoke('setNativeThemeSetting', theme);
  },
  setThemeSetting: (theme: ThemeSetting) => {
    ipcRenderer.invoke('setThemeSetting', theme);
  },
  setIsOpenOnStartup: (isOpenOnStartup: boolean) => {
    ipcRenderer.invoke('setIsOpenOnStartup', isOpenOnStartup);
  },
  getSetIsNotificationsEnabled: (isNotificationsEnabled?: boolean) => {
    ipcRenderer.invoke('getSetIsNotificationsEnabled', isNotificationsEnabled);
  },
  getSetIsPreReleaseUpdatesEnabled: (isPreReleaseUpdatesEnabled?: boolean) => {
    ipcRenderer.invoke(
      'getSetIsPreReleaseUpdatesEnabled',
      isPreReleaseUpdatesEnabled,
    );
  },
  getSetIsDeveloperModeEnabled: (isDeveloperModeEnabled?: boolean) => {
    ipcRenderer.invoke('getSetIsDeveloperModeEnabled', isDeveloperModeEnabled);
  },

  // Notifications
  getNotifications: () => ipcRenderer.invoke('getNotifications'),
  addNotification: (notification: Notification) => {
    ipcRenderer.invoke('addNotification', notification);
  },
  removeNotifications: () => ipcRenderer.invoke('removeNotifications'),
  markAllAsRead: () => ipcRenderer.invoke('markAllAsRead'),

  // Ports
  checkPorts: (ports: number[]) => {
    ipcRenderer.invoke('checkPorts', ports);
  },
});
