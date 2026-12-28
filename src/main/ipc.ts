import { type IpcMainInvokeEvent, ipcMain } from 'electron';
import type { MainChannel, MainResult } from '../common/ipc';
import { type NodePackage, NodeStoppedBy } from '../common/node';
import type { ThemeSetting } from '../common/settings';
import { applicationLifecycle } from './applicationLifecycle';
import { runBenchmark } from './benchbuddy/runBenchmark';
import getDebugInfo from './debug';
import { openDialogForStorageLocation } from './dialog';
import {
  getNodesDirPathDetails,
  getSystemDiskSize,
  getSystemFreeDiskSpace,
} from './files';
import { getRuntime } from './health/runtime';
import { onUserChangedLanguage } from './i18nMain';
import {
  asBoolean,
  asConfigValues,
  asId,
  asOneOf,
  asOptionalBoolean,
  asOptionalString,
  asString,
  assertTrustedSender,
  getField,
} from './ipcValidation';
import { getFailSystemRequirements } from './minSystemRequirement';
import { checkSystemHardware, getMainProcessUsage } from './monitor';
import {
  addNode,
  applyNodeUpdate,
  getNodeStartCommand,
  getNodeUpdateForDisplay,
  removeNode,
  resetNodeConfig,
  sendNodeLogs,
  startNode,
  stopNode,
  stopSendingNodeLogs,
  updateNodeSettings,
} from './nodeManager';
import {
  addNodePackage,
  removeNodePackage,
  startNodePackage,
  stopNodePackage,
} from './nodePackageManager';
import { getPodmanDetails } from './podman/details';
import installPodman from './podman/install/install';
import { isPodmanInstalled, isPodmanRunning } from './podman/podman';
import startPodman from './podman/start';
import { updatePodman } from './podman/update';
import { getBenchmarks } from './state/benchmark';
import { getNodeLibrary, getNodePackageLibrary } from './state/nodeLibrary';
import { getNodePackage, getUserNodePackages } from './state/nodePackages';
import { getNode, getNodes, getUserNodes } from './state/nodes';
import {
  getNotifications,
  markAllAsRead,
  removeNotifications,
} from './state/notifications';
import {
  getSetHasSeenAlphaModal,
  getSetHasSeenSplashscreen,
  getSetIsDeveloperModeEnabled,
  getSetIsNotificationsEnabled,
  getSetIsPreReleaseUpdatesEnabled,
  getSettings,
  setIsOpenOnStartup,
  setNativeThemeSetting,
  setThemeSetting,
} from './state/settings';
import { importLegacySyncMilestones } from './state/syncMilestones';
import { getSystemInfo } from './systemInfo';
import { resolveAddNodePackageRequest, resolveNodeSpec } from './trustedSpecs';

const THEME_SETTINGS: readonly ThemeSetting[] = ['light', 'dark', 'auto'];

const asLanguageCode = (value: unknown) => {
  const code = asString(value, 'language', 35);
  if (!/^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8})*$/u.test(code)) {
    throw new Error('Invalid language.');
  }
  return code;
};

type Handler<C extends MainChannel> = (
  event: IpcMainInvokeEvent,
  ...args: unknown[]
) => MainResult<C> | Promise<MainResult<C>>;

/**
 * Registers an IPC handler that only answers the app's own page. Its result
 * must match the contract in src/common/ipc.ts. Arguments are unknown so
 * each handler has to validate them.
 */
const handle = <C extends MainChannel>(channel: C, listener: Handler<C>) => {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedSender(event);
    return listener(event, ...args);
  });
};

const getRemovalOptions = (options: unknown) => {
  if (
    typeof options !== 'object' ||
    options === null ||
    !('isDeleteStorage' in options) ||
    typeof options.isDeleteStorage !== 'boolean'
  ) {
    throw new Error('Choose whether to keep node storage and try again.');
  }
  if (!options.isDeleteStorage) return { isDeleteStorage: false };

  const paths =
    'expectedStoragePaths' in options
      ? options.expectedStoragePaths
      : undefined;
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    !paths.every((entry) => typeof entry === 'string' && entry.length > 0)
  ) {
    throw new Error('Confirm the storage paths before trying again.');
  }
  return { isDeleteStorage: true, expectedStoragePaths: paths };
};

export const initialize = () => {
  handle('getRuntime', getRuntime);
  handle('importLegacySyncHistory', (_event, entries) =>
    importLegacySyncMilestones(entries, (id) => !!getNodePackage(id)),
  );
  handle('getSystemFreeDiskSpace', () => {
    return getSystemFreeDiskSpace();
  });
  handle('getSystemDiskSize', () => {
    return getSystemDiskSize();
  });
  handle('getDebugInfo', getDebugInfo);
  handle('getMainProcessUsage', getMainProcessUsage);
  handle('checkSystemHardware', checkSystemHardware);
  handle('getSystemInfo', getSystemInfo);
  handle('getBenchmarks', getBenchmarks);
  handle('runBenchmark', runBenchmark);

  handle('getFailSystemRequirements', getFailSystemRequirements);
  handle('closeApp', () => applicationLifecycle.requestQuit());

  // Multi-node
  handle('getNodes', getNodes);
  handle('getUserNodes', getUserNodes);
  handle('getUserNodePackages', getUserNodePackages);

  handle(
    'addNodePackage',
    async (
      _event,
      nodeSpec,
      services,
      settings,
    ): Promise<{ node: NodePackage }> => {
      // Specs are looked up in the bundled library by ID, not taken from
      // the request.
      const request = resolveAddNodePackageRequest(
        nodeSpec,
        services,
        settings,
      );
      const node = await addNodePackage(
        request.packageSpec,
        request.services,
        request.settings,
      );
      return { node };
    },
  );
  handle('removeNodePackage', (_event, nodeId, options) => {
    return removeNodePackage(asId(nodeId), getRemovalOptions(options));
  });
  handle('startNodePackage', (_event, nodeId) => {
    return startNodePackage(asId(nodeId));
  });
  handle('stopNodePackage', (_event, nodeId) => {
    return stopNodePackage(asId(nodeId), NodeStoppedBy.user);
  });
  handle('addNode', (_event, nodeSpec, storageLocation) => {
    return addNode(
      resolveNodeSpec(nodeSpec),
      asOptionalString(storageLocation, 'storage location'),
    );
  });
  handle('updateNode', (_event, nodeId, propertiesToUpdate) => {
    // Storage ownership and runtime paths are managed by the main process.
    if (
      !propertiesToUpdate ||
      typeof propertiesToUpdate !== 'object' ||
      Object.keys(propertiesToUpdate).length !== 1 ||
      !Object.hasOwn(propertiesToUpdate, 'config')
    ) {
      throw new Error('Unsupported node update.');
    }
    const configValues = asConfigValues(
      getField(getField(propertiesToUpdate, 'config'), 'configValuesMap'),
    );
    if (!configValues) throw new Error('Unsupported node update.');
    return updateNodeSettings(asId(nodeId), configValues);
  });
  handle('removeNode', (_event, nodeId, options) => {
    return removeNode(asId(nodeId), getRemovalOptions(options));
  });
  handle('startNode', (_event, nodeId) => {
    return startNode(asId(nodeId));
  });
  handle('getNodeStartCommand', (_event, nodeId) => {
    return getNodeStartCommand(asId(nodeId));
  });
  handle('stopNode', (_event, nodeId) => {
    return stopNode(asId(nodeId), NodeStoppedBy.user);
  });
  handle('openDialogForStorageLocation', () => {
    return openDialogForStorageLocation();
  });
  handle('resetNodeConfig', (_event, nodeId) => {
    return resetNodeConfig(asId(nodeId));
  });
  handle('sendNodeLogs', (_event, nodeId) => {
    return sendNodeLogs(asId(nodeId));
  });
  handle('stopSendingNodeLogs', (_event, nodeId) => {
    return stopSendingNodeLogs(nodeId === undefined ? undefined : asId(nodeId));
  });

  // Default Node storage location
  handle('getNodesDefaultStorageLocation', getNodesDirPathDetails);

  // Node library
  handle('getNodeLibrary', getNodeLibrary);
  handle('getNodePackageLibrary', getNodePackageLibrary);
  handle('getCheckForControllerUpdate', (_event, nodeId) => {
    return getNodeUpdateForDisplay(asId(nodeId));
  });
  handle('applyNodeUpdate', async (_event, nodeId) => {
    const id = asId(nodeId);
    if (!(await applyNodeUpdate(id))) return false;
    return getNode(id)?.runtime.pendingHealthCheck ? 'configured' : true;
  });

  // Podman
  handle('getIsPodmanInstalled', isPodmanInstalled);
  handle('installPodman', installPodman);
  handle('getIsPodmanRunning', isPodmanRunning);
  handle('getPodmanDetails', getPodmanDetails);
  handle('startPodman', startPodman);
  handle('updatePodman', updatePodman);

  // Settings
  handle('getSetHasSeenSplashscreen', (_event, hasSeen) => {
    return getSetHasSeenSplashscreen(asOptionalBoolean(hasSeen, 'value'));
  });
  handle('getSetHasSeenAlphaModal', (_event, hasSeen) => {
    return getSetHasSeenAlphaModal(asOptionalBoolean(hasSeen, 'value'));
  });
  handle('getSettings', getSettings);
  handle('setLanguage', (_event, languageCode) => {
    return onUserChangedLanguage(asLanguageCode(languageCode));
  });
  handle('setNativeThemeSetting', (_event, theme) => {
    return setNativeThemeSetting(asOneOf(theme, THEME_SETTINGS, 'theme'));
  });
  handle('setThemeSetting', (_event, theme) => {
    return setThemeSetting(asOneOf(theme, THEME_SETTINGS, 'theme'));
  });
  handle('setIsOpenOnStartup', (_event, isOpenOnStartup) => {
    return setIsOpenOnStartup(asBoolean(isOpenOnStartup, 'value'));
  });
  handle('getSetIsNotificationsEnabled', (_event, isNotificationsEnabled) => {
    return getSetIsNotificationsEnabled(
      asOptionalBoolean(isNotificationsEnabled, 'value'),
    );
  });
  handle(
    'getSetIsPreReleaseUpdatesEnabled',
    (_event, isPreReleaseUpdatesEnabled) => {
      return getSetIsPreReleaseUpdatesEnabled(
        asOptionalBoolean(isPreReleaseUpdatesEnabled, 'value'),
      );
    },
  );
  handle('getSetIsDeveloperModeEnabled', (_event, isDeveloperModeEnabled) => {
    return getSetIsDeveloperModeEnabled(
      asOptionalBoolean(isDeveloperModeEnabled, 'value'),
    );
  });

  // Notifications
  handle('getNotifications', getNotifications);
  handle('removeNotifications', removeNotifications);
  handle('markAllAsRead', markAllAsRead);
};
