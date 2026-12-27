import type { BrowserWindow } from 'electron';

// import logger from './logger';

let mainWindow: BrowserWindow | null = null;

export const setWindow = (inMainWindow: BrowserWindow | null): void => {
  mainWindow = inMainWindow;
};

export const send = (channel: string, ...args: any[]): void => {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    mainWindow.webContents.isDestroyed()
  ) {
    return;
  }
  // console.log('sending', channel, args);
  mainWindow.webContents.send(channel, args);
};

export const CHANNELS = {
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
export const CHANNELS_ARRAY = Object.keys(CHANNELS);
