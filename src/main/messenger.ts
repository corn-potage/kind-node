import type { BrowserWindow } from 'electron';
import {
  CHANNELS,
  type RendererChannel,
  type RendererEvents,
} from '../common/ipc';
import { getMainWindow, setMainWindow } from './appWindow';

export { CHANNELS };

export const setWindow = (window: BrowserWindow | null): void =>
  setMainWindow(window);

/** Sends a message to the UI. The preload script spreads the arguments. */
export const send = <C extends RendererChannel>(
  channel: C,
  ...args: RendererEvents[C]
): void => {
  const mainWindow = getMainWindow();
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    mainWindow.webContents.isDestroyed()
  ) {
    return;
  }
  mainWindow.webContents.send(channel, args);
};
