import { autoUpdater, dialog } from 'electron';
import { expect, test, vi } from 'vitest';
import { autoUpdateLogger } from '../../main/logger';
import { checkForUpdates, initialize } from '../../main/updater';
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    app: { getVersion: () => '1.0.0' },
    autoUpdater: Object.assign(new EventEmitter(), {
      setFeedURL: vi.fn(),
      checkForUpdates: vi.fn(),
    }),
    dialog: { showMessageBox: vi.fn(async () => ({ response: 1 })) },
  };
});
vi.mock('../../main/nn-auto-updater/githubReleases', () => ({}));
vi.mock('../../main/platform', () => ({ isLinux: () => false }));
vi.mock('../../main/applicationLifecycle', () => ({
  applicationLifecycle: {},
}));
vi.mock('../../main/i18nMain', () => ({
  default: { getFixedT: () => (key: string) => key },
}));
vi.mock('../../main/logger', () => ({
  autoUpdateLogger: { info: vi.fn(), error: vi.fn() },
}));
test('native events use the latest window exactly once and survive window closure', () => {
  const closed = { isDestroyed: () => true } as Electron.BrowserWindow;
  const current = { isDestroyed: () => false } as Electron.BrowserWindow;
  initialize(closed);
  initialize(current);
  checkForUpdates(true);
  autoUpdater.emit('update-not-available');
  expect(dialog.showMessageBox).toHaveBeenCalledWith(
    current,
    expect.any(Object),
  );
  autoUpdater.emit('update-downloaded');
  expect(dialog.showMessageBox).toHaveBeenCalledTimes(2);
  initialize(closed);
  autoUpdater.emit('update-downloaded');
  expect(dialog.showMessageBox).toHaveBeenLastCalledWith(expect.any(Object));
  autoUpdater.emit('error', new Error('offline'));
  expect(autoUpdateLogger.error).toHaveBeenCalledOnce();
  expect(autoUpdater.setFeedURL).toHaveBeenCalledOnce();
});
