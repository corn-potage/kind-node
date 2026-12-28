import type { BrowserWindow } from 'electron';
import { expect, test, vi } from 'vitest';
import { send, setWindow } from '../../main/messenger';

test('background state changes skip destroyed windows and reach a reopened window', () => {
  const deliver = vi.fn(() => {
    throw new Error('Object has been destroyed');
  });
  const window = {
    isDestroyed: () => true,
    webContents: { isDestroyed: () => true, send: deliver },
  };
  setWindow(window as unknown as BrowserWindow);
  send('openPodmanModal');
  window.isDestroyed = () => false;
  send('openPodmanModal');
  expect(deliver).not.toHaveBeenCalled();
  const reopened = vi.fn();
  setWindow({
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: reopened },
  } as unknown as BrowserWindow);
  send('openPodmanModal');
  expect(reopened).toHaveBeenCalledOnce();
  setWindow(null);
});
