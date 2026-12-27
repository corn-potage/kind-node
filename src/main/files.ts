import { access, mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';
import checkDiskSpace from 'check-disk-space';

import { app } from 'electron';
import type { NodeId, NodeRuntime } from '../common/node';

import logger from './logger';
import {
  createManagedStorage,
  inspectManagedStorage,
  removeManagedStorage,
} from './managedStorage';

import du from 'du';

logger.info(`App data dir: ${app.getPath('appData')}`);
logger.info(`User data dir: ${app.getPath('userData')}`);
logger.info(`logs dir: ${app.getPath('logs')}`);

export const __dirname = url.fileURLToPath(new URL('.', import.meta.url));

export const getNNDirPath = (): string => {
  // In packaged build...
  // Linux: ~/.config/KindNode
  // macOS: ~/Library/Application Support/KindNode (space causes issues)
  return app.getPath('userData');
};

/**
 *
 * @returns getNNDirPath + '/nodes'
 */
export const getNodesDirPath = (): string => {
  return path.join(getNNDirPath(), 'nodes');
};

export const checkAndOrCreateDir = async (dirPath: string) => {
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  if (!(await stat(dirPath)).isDirectory()) {
    throw new Error(`"${dirPath}" is not a directory.`);
  }
};

export const doesFileOrDirExist = async (
  fileOrDirPath: string,
): Promise<boolean> => {
  try {
    await access(fileOrDirPath);
    logger.info(`doesFileOrDirExist path ${fileOrDirPath} exists`);
    return true;
  } catch {
    logger.info(`doesFileOrDirExist path ${fileOrDirPath} does NOT exist`);
    return false;
  }
};

export const createNodeStorage = async (
  ownerId: NodeId,
  storageLocation?: string,
  onPlanned?: (dataDir: string) => void,
) => {
  const parentPath = storageLocation ?? getNodesDirPath();
  if (parentPath === getNodesDirPath()) {
    await checkAndOrCreateDir(parentPath);
  }
  return createManagedStorage(ownerId, parentPath, onPlanned);
};

type NodeStorage = Pick<NodeRuntime, 'dataDir' | 'storageOwnership'>;

const getProtectedStoragePaths = () => [
  app.getPath('home'),
  app.getPath('appData'),
  getNNDirPath(),
  getNodesDirPath(),
];

export const assertNodeStorageCanBeDeleted = (
  ownerId: NodeId,
  runtime: NodeStorage,
  otherStoragePaths: string[] = [],
) =>
  inspectManagedStorage(
    ownerId,
    runtime,
    getProtectedStoragePaths(),
    otherStoragePaths,
  );

export const deleteNodeStorageDirectory = (
  ownerId: NodeId,
  runtime: NodeStorage,
  otherStoragePaths: string[] = [],
) =>
  removeManagedStorage(
    ownerId,
    runtime,
    getProtectedStoragePaths(),
    otherStoragePaths,
  );

export const gethDataDir = (): string => {
  return `${getNNDirPath()}/geth-mainnet`;
};

/**
 * @param diskSpacePath fold path to check free disk space at. Helpful for checking
 * free space on different storage devices.
 * @returns (GBs) free storage space
 */
export const getSystemFreeDiskSpace = async (
  diskSpacePath?: string,
): Promise<number> => {
  const pathToCheck: string = diskSpacePath || app.getPath('userData');
  // https://github.com/Alex-D/check-disk-space/issues/30
  // @ts-ignore:next-line
  const diskSpace = await checkDiskSpace(pathToCheck);
  console.log('diskSpace: ', diskSpace);
  const freeInGBs = diskSpace.free * 1e-9;
  return freeInGBs;
};

export type CheckStorageDetails = {
  folderPath: string;
  freeStorageGBs: number;
};

export const getNodesDirPathDetails =
  async (): Promise<CheckStorageDetails> => {
    const folderPath = getNodesDirPath();
    const freeStorageGBs = await getSystemFreeDiskSpace(folderPath);
    return {
      folderPath,
      freeStorageGBs,
    };
  };

export const getSystemDiskSize = async (): Promise<number> => {
  // https://github.com/Alex-D/check-disk-space/issues/30
  // @ts-ignore:next-line
  const diskSpace = await checkDiskSpace(app.getPath('userData'));
  const sizeInGBs = diskSpace.size * 1e-9;
  return sizeInGBs;
};

export const tryCalcDiskSpace = async (dirPath: string) => {
  let diskUsedInGBs;
  try {
    diskUsedInGBs = (await du(dirPath)) * 1e-9;
  } catch (err) {
    console.info(
      `Cannot calculate disk usage at ${dirPath}. Could be changing files.`,
    );
  }
  return diskUsedInGBs;
};

/**
 * May return undefined if files are changining while trying to calculate
 * disk usage.
 */
export const getUsedDiskSpace = async (
  dirPath: string,
): Promise<number | undefined> => {
  let diskUsedInGBs = await tryCalcDiskSpace(dirPath);
  // geth may cleanup mid calculation
  if (diskUsedInGBs === undefined) {
    diskUsedInGBs = await tryCalcDiskSpace(dirPath);
  }
  // logger.info(`Geth disk used (GBs): ${diskUsedInGBs}`);
  return diskUsedInGBs;
};

export const getGethLogs = async () => {
  try {
    const gethLogFile = await readFile(
      path.join(app.getPath('logs'), 'geth', 'application.log'),
    );
    return gethLogFile.toString().split('\n');
  } catch (err) {
    logger.error('getGethLogs error:', err);
  }
  return undefined;
};

export const getGethErrorLogs = async () => {
  try {
    const gethLogFile = await readFile(
      path.join(app.getPath('logs'), 'geth', 'error.log'),
    );
    return gethLogFile.toString().split('\n');
  } catch (err) {
    logger.error('getGethErrorLogs error:', err);
  }
  return undefined;
};

// // process.resourcesPath on Mac with npm start: /Users/johns/dev/kind-node/node_modules/electron/dist/Electron.app/Contents/Resources
// // process.resourcesPath on Mac, packaged: /Applications/KindNode.app/Contents/Resources
// // __dirname on Mac with npm start: /Users/johns/dev/kind-node/src
// // __dirname on Mac, packaged: /Applications/KindNode.app/Contents/Resources/app.asar/dist
export const getNodeSpecificationsFolder = (): string => {
  // logger.info(`getNodeSpecificationsFolder: __dirname: ${__dirname}`);
  // logger.info(
  //   `getNodeSpecificationsFolder: (process as any).resourcesPath: ${
  //     (process as any).resourcesPath
  //   }`,
  // );

  if (process.env.NODE_ENV === 'development') {
    return path.resolve(__dirname, '..', 'common', 'NodeSpecs');
  }

  return path.resolve((process as any).resourcesPath, 'NodeSpecs');
};

// dev, ubuntu: __dirname:
//  /home/johns/dev/kind-node/src/main',
// dev, ubuntu: process.resourcesPath:
//  /home/johns/dev/kind-node/node_modules/electron/dist/resources',

// packaged, ubuntu: __dirname:
//  /opt/KindNode/resources/app.asar/dist/main',
// packaged, ubuntu: process.resourcesPath:
//  /opt/KindNode/resources',
export const getAssetsFolder = (): string => {
  logger.info(`getAssetsFolder: __dirname: ${__dirname}`);
  logger.info(
    `getAssetsFolder: (process as any).resourcesPath: ${
      (process as any).resourcesPath
    }`,
  );

  if (process.env.NODE_ENV === 'development') {
    return path.resolve(__dirname, '..', '..', 'assets');
  }

  if (process.env.TEST === 'true') {
    return 'assets';
  }

  return path.resolve((process as any).resourcesPath, 'assets');
};
