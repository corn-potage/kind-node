import { EventEmitter } from 'node:events';
// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, test, vi } from 'vitest';
test('isolated tray preload renders Podman and sends a single stop request', () => {
  const ipcRenderer = Object.assign(new EventEmitter(), { send: vi.fn() });
  const html = readFileSync('assets/trayIndex.html', 'utf8');
  expect(html).not.toContain('<script');
  document.body.innerHTML = '<div id="menu-container"></div>';
  runInNewContext(readFileSync('assets/trayIndex.cjs', 'utf8'), {
    document,
    require: (name: string) => {
      expect(name).toBe('electron');
      return { ipcRenderer };
    },
  });
  const state = {
    nodePackageTrayMenu: [] as const,
    podmanMenuItem: { status: 'isRunning' },
    statusIcons: { default: '' },
  };
  ipcRenderer.emit('update-menu', {}, state);
  ipcRenderer.emit('update-menu', {}, state);
  const item = document.querySelector<HTMLElement>('.menu-item');
  expect(item.textContent).toContain('Running');
  ipcRenderer.send.mockClear();
  item.click();
  expect(ipcRenderer.send).toHaveBeenCalledExactlyOnceWith('podman-click');
});
