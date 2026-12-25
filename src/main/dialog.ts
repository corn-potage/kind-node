import { type BrowserWindow, dialog } from 'electron';

import {
  type CheckStorageDetails,
  getNodesDirPath,
  getSystemFreeDiskSpace,
} from './files';
import i18nMain from './i18nMain';
import logger from './logger';
import { getMainWindow } from './main';

const t = i18nMain.getFixedT(null, 'dialog');

export const openDialogForStorageLocation = async (): Promise<
  CheckStorageDetails | undefined
> => {
  const mainWindow: BrowserWindow | null = getMainWindow();
  if (!mainWindow) {
    logger.error(
      'Unable to open dialog to select storage location. mainWindow is null.',
    );
    return;
  }
  const defaultPath = getNodesDirPath();
  const result = await dialog.showOpenDialog(mainWindow, {
    title: t('SelectNodeFolder'),
    defaultPath,
    properties: ['openDirectory'],
  });
  console.log('dir select result: ', result);
  if (result.canceled) {
    return;
  }
  if (result.filePaths) {
    if (result.filePaths.length > 0) {
      const folderPath = result.filePaths[0];
      const freeStorageGBs = await getSystemFreeDiskSpace(folderPath);
      return {
        folderPath,
        freeStorageGBs,
      };
    }
  }

  return;
};
