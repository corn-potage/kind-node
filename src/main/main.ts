/**
 * This module executes inside of electron's main process. You can start
 * electron renderer process from here and communicate with the other processes
 * through IPC.
 *
 * When running `npm run build` or `npm run build:main`, this file is compiled to
 * `./src/main.js` using webpack. This gives us some performance wins.
 */
import path from 'node:path';
import url from 'node:url';
import dotenv from 'dotenv';
import { BrowserWindow, app, shell } from 'electron';

import {
  REACT_DEVELOPER_TOOLS,
  installExtension,
} from 'electron-extension-installer';
import { setCorsForKindNode } from './corsMiddleware';
import * as cronJobs from './cronJobs';
import * as i18nMain from './i18nMain';
import * as ipc from './ipc';
import { setTrustedRenderer } from './ipcValidation';
import { initialize as initNodeLifecycle } from './lifecycleStartup';
import logger from './logger';
import MenuBuilder from './menu';
import { setWindow } from './messenger';
import * as monitor from './monitor';
import { onExit as onExitNodeManager } from './nodeManager';
import { isLinux } from './platform';
import * as power from './power';
import * as processExit from './processExit';
import * as systemInfo from './systemInfo';
import * as tray from './tray';
import * as updater from './updater';

if (process.env.NODE_ENV === 'development') {
  dotenv.config();
}

// todo: when moving from require to imports
const isTest = process.env.TEST === 'true';

// todo: Turned off when switching to ESM modules. Do we need this?
// https://www.electronforge.io/config/makers/squirrel.windows#handling-startup-events
// if (require('electron-squirrel-startup')) {
//   app.quit();
// }

// fixPathEnvVar();
logger.info(`KINDNODE_ENV: ${process.env.KINDNODE_ENV}`);

let mainWindow: BrowserWindow | null = null;
export const getMainWindow = () => mainWindow;
let menuBuilder: MenuBuilder | null = null;
export const getMenuBuilder = () => menuBuilder;

// if (process.env.NODE_ENV === 'production') {
//   const sourceMapSupport = require('source-map-support');
//   sourceMapSupport.install();
// }

const isDevelopment =
  process.env.NODE_ENV === 'development' || process.env.DEBUG_PROD === 'true';

// if (isDevelopment) {
//   require('electron-debug')();
// }

export const __dirname = url.fileURLToPath(new URL('.', import.meta.url));

console.log('electron.app.getAppPath(): ', app.getAppPath());
const preloadPath = path.resolve(app.getAppPath(), '.vite/build/preload.cjs');
console.log('preloadPath:', preloadPath);

// __dirname = package.json dir or app.asar in build. works in dev and built app.
// electron.app.getAppPath() = ../../__dirname (I think .vite/build/__dirname)
// const RESOURCES_PATH = app.isPackaged
//   ? path.join(__dirname)
//   : path.join(__dirname, '..', '..', 'assets'); // starting point: .vite/build/main.cjs
const RESOURCES_PATH = __dirname;

const getAssetPath = (...paths: string[]): string => {
  logger.info('RESOURCES_PATH: ', RESOURCES_PATH);
  return path.join(RESOURCES_PATH, ...paths);
};

export const createWindow = async () => {
  // let name: string;
  // if (windowName === 'log') {
  //   name = getLogWindowName();
  // } else {
  //   name = windowName;
  // }
  if (isDevelopment) {
    // Optional tool. The window should still open if it can't be downloaded.
    try {
      // https://github.com/MarshallOfSound/electron-devtools-installer/issues/238
      await installExtension(REACT_DEVELOPER_TOOLS, {
        loadExtensionOptions: {
          allowFileAccess: true,
        },
      });
    } catch (err) {
      logger.warn(`React Developer Tools not installed: ${err}`);
    }
  }

  const preloadPath = path.join(__dirname, 'preload.cjs');
  console.log('preloadPath: ', preloadPath);
  const browserWindowOptions: Electron.BrowserWindowConstructorOptions = {
    titleBarOverlay: true,
    titleBarStyle: 'hiddenInset',

    show: false,
    minWidth: 980,
    minHeight: 480,
    width: 1068,
    height: 780,
    icon: '/public/icon.png',
    webPreferences: {
      // contextIsolation: true,
      // sandbox: true,
      preload: preloadPath,
    },
    vibrancy: process.platform === 'darwin' ? 'sidebar' : undefined,
  };

  // Icon set on window is only required on linux
  // https://www.electronforge.io/guides/create-and-add-icons#linux
  if (isLinux()) {
    const iconPath = isDevelopment
      ? 'assets/icon.png'
      : '/usr/share/icons/hicolor/256x256/apps/kind-node.png';
    browserWindowOptions.icon = iconPath;
  }
  mainWindow = new BrowserWindow(browserWindowOptions);

  console.log(
    'MAIN_WINDOW_VITE_DEV_SERVER_URL: ',
    MAIN_WINDOW_VITE_DEV_SERVER_URL,
  );
  const indexHtmlPath = path.join(
    __dirname,
    `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`,
  );
  // Only this page may call the main process over IPC.
  setTrustedRenderer({
    devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL || undefined,
    indexHtmlPath,
  });
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(indexHtmlPath);
  }

  // mainWindow.loadURL(resolveHtmlPath('index.html'));

  mainWindow.on('ready-to-show', () => {
    if (!mainWindow) {
      throw new Error('"mainWindow" is not defined');
    }
    if (process.env.START_MINIMIZED) {
      mainWindow.minimize();
    } else {
      mainWindow.show();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // App auto updates
  updater.initialize(mainWindow);
  // disabled in dev env
  if (!isDevelopment && !isTest) {
    updater.checkForUpdates(false);
  } else {
    logger.info(
      'updater.checkForUpdates() skipped. Disabled in development env',
    );
  }

  menuBuilder = new MenuBuilder(mainWindow);
  menuBuilder.buildMenu();

  setWindow(mainWindow);

  // Open urls in the user's browser
  mainWindow.webContents.setWindowOpenHandler((edata) => {
    shell.openExternal(edata.url);
    return { action: 'deny' };
  });

  // Intercepts web requests from the UI an internet and sets origins
  setCorsForKindNode(mainWindow);
};

/**
 * Add event listeners...
 */

app.on('window-all-closed', () => {
  // Respect the OSX convention of having the application in memory even
  // after all windows have been closed
  if (process.platform !== 'darwin') {
    onExit();
    app.quit();
  }
});

// This is called by the tray icon "Quit" menu item
let isFullQuit = false;
export const fullQuit = () => {
  isFullQuit = true;
  onExit();
  app.quit();
};

export const setFullQuitForNextQuit = (_isNextQuitAFullQuit: boolean) => {
  isFullQuit = _isNextQuitAFullQuit;
};

// app.on('will-quit') is emitted on app.quit() after all windows have been closed
// However, we don't want it to close the tray window! So we catch the quit action and stop
// it before it closes the tray window, and we only close the main window.

app.on('before-quit', (e) => {
  // Remove dev env check to test background. This is to prevent
  // multiple instances of the app staying open in dev env where we
  // regularly quit the app.
  logger.info(`app.on('will-quit'): isFullQuit: ${isFullQuit}`);
  if (isFullQuit || process.env.NODE_ENV === 'development') {
    // if (isFullQuit) {
    logger.info('quitting app from background');
    onExit();
    // continue with quitting
  } else {
    logger.info('quitting app from foreground');
    // This allows NN to run in the background. The purpose is to keep a tray icon updated,
    // monitor node's statuses and alert the user when a node is down, and to continuously
    // track node usage.
    e.preventDefault(); // halts electron's full quitting action
    mainWindow?.close(); // close the main window
    if (process.platform === 'darwin' && app.dock) {
      app.dock.hide(); // app appears "quitted" in the dock
    }
  }
});

app.on('ready', () => {
  createWindow();
  initialize();
});

app.on('activate', () => {
  // On macOS it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (mainWindow === null) createWindow();
});

const onExit = () => {
  onExitNodeManager();
  monitor.onExit();
  cronJobs.onExit();
};

// no blocking work
const initialize = () => {
  logger.info('Initializing main process work...');
  ipc.initialize();
  power.initialize();
  initNodeLifecycle();
  systemInfo.initialize();
  processExit.initialize();
  processExit.registerExitHandler(fullQuit);
  monitor.initialize();
  cronJobs.initialize();
  i18nMain.initialize();
  tray.initialize(getAssetPath);
  console.log('app locale: ', app.getLocale());
  console.log('app LocaleCountryCode: ', app.getLocaleCountryCode());
};

logger.info(`app name: ${app.getName()}`);
