import type { BrowserWindow } from 'electron';
import {
  CHANNELS,
  type RendererChannel,
  type RendererEvents,
} from '../common/ipc';

export { CHANNELS };

let mainWindow: BrowserWindow | null = null;

export const setWindow = (inMainWindow: BrowserWindow | null): void => {
  mainWindow = inMainWindow;
};

/** Sends a message to the UI. The preload script spreads the arguments. */
export const send = <C extends RendererChannel>(
  channel: C,
  ...args: RendererEvents[C]
): void => {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    mainWindow.webContents.isDestroyed()
  ) {
    return;
  }
  mainWindow.webContents.send(channel, args);
};
