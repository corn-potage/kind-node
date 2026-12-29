import { type BrowserWindow, type WebContents, shell } from 'electron';
import { isTrustedRendererUrl } from './ipcValidation';
import logger from './logger';

/**
 * Keeps the app window on the app's own page. Links open in the user's
 * browser only for web addresses; other schemes (file:, custom protocols)
 * are refused.
 */

export const isAllowedExternalUrl = (rawUrl: string): boolean => {
  try {
    const url = new URL(rawUrl);
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.username === '' &&
      url.password === ''
    );
  } catch {
    return false;
  }
};

export const openExternalUrl = (rawUrl: string) => {
  if (!isAllowedExternalUrl(rawUrl)) {
    logger.warn('Refused to open a link that is not a web address.');
    return;
  }
  shell.openExternal(rawUrl).catch((err) => logger.error(err));
};

/** Only the clipboard write used by copy buttons is granted. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write']);

export const hardenWebContents = (webContents: WebContents) => {
  webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: 'deny' };
  });
  webContents.on('will-navigate', (event, url) => {
    if (!isTrustedRendererUrl(url)) {
      event.preventDefault();
      openExternalUrl(url);
    }
  });
  webContents.on('will-redirect', (event, url) => {
    if (!isTrustedRendererUrl(url)) event.preventDefault();
  });
  webContents.on('will-attach-webview', (event) => event.preventDefault());

  const { session } = webContents;
  session.setPermissionRequestHandler(
    (contents, permission, callback, details) => {
      callback(
        contents === webContents &&
          ALLOWED_PERMISSIONS.has(permission) &&
          isTrustedRendererUrl(details.requestingUrl),
      );
    },
  );
  session.setPermissionCheckHandler(
    (contents, permission, requestingOrigin) =>
      contents === webContents &&
      ALLOWED_PERMISSIONS.has(permission) &&
      requestingOrigin !== undefined,
  );
};

export const hardenWindow = (window: BrowserWindow) =>
  hardenWebContents(window.webContents);

/** Web preferences for any window that loads the app's page. */
export const SECURE_WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  webviewTag: false,
  allowRunningInsecureContent: false,
} as const;

export const isTraySender = (
  event: Electron.IpcMainEvent,
  window: BrowserWindow | null,
  url: string,
) => {
  if (!window || window.isDestroyed()) return false;
  const contents = window.webContents;
  return (
    !contents.isDestroyed() &&
    event.sender === contents &&
    !!event.senderFrame &&
    event.senderFrame === contents.mainFrame &&
    event.senderFrame.url === url
  );
};
