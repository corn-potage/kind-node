import type { EventEmitter } from 'node:events';
import { beforeAll, expect, test, vi } from 'vitest';

type Listener = (...args: unknown[]) => void;
type ExposedIpc = {
  on: (channel: string, listener: Listener) => () => void;
  removeListener: (channel: string, listener: Listener) => void;
};

const { emitter, exposed } = vi.hoisted(() => ({
  emitter: { current: undefined as unknown as EventEmitter },
  exposed: {} as { electron?: { ipcRenderer: ExposedIpc } },
}));

vi.mock('electron', () => {
  const ipc = new (require('node:events').EventEmitter)();
  emitter.current = ipc;
  return {
    contextBridge: {
      exposeInMainWorld: (_key: string, api: { ipcRenderer: ExposedIpc }) => {
        exposed.electron = api;
      },
    },
    ipcRenderer: ipc,
  };
});

beforeAll(async () => {
  await import('../../main/preload');
});

const send = (channel: string, ...args: unknown[]) =>
  emitter.current.emit(channel, { sender: 'main' }, ...args);

test('each subscription is removed by the function it returns', () => {
  const ipcRenderer = exposed.electron?.ipcRenderer as ExposedIpc;
  const first = vi.fn();
  const second = vi.fn();
  const unsubscribeFirst = ipcRenderer.on('userNodes', first);
  const unsubscribeSecond = ipcRenderer.on('userNodes', second);

  send('userNodes', ['a']);
  expect(first).toHaveBeenCalledWith('a');
  unsubscribeFirst();
  unsubscribeFirst();
  send('userNodes', ['b']);
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
  unsubscribeSecond();
  expect(emitter.current.listenerCount('userNodes')).toBe(0);
});

test('removeListener removes the wrapped listener', () => {
  const ipcRenderer = exposed.electron?.ipcRenderer as ExposedIpc;
  const listener = vi.fn();
  ipcRenderer.on('theme', listener);
  ipcRenderer.removeListener('theme', listener);
  send('theme');
  expect(listener).not.toHaveBeenCalled();
  expect(emitter.current.listenerCount('theme')).toBe(0);
});

test('invalid channels are not subscribed', () => {
  const ipcRenderer = exposed.electron?.ipcRenderer as ExposedIpc;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const unsubscribe = ipcRenderer.on('not-a-channel', vi.fn());
  expect(typeof unsubscribe).toBe('function');
  expect(emitter.current.listenerCount('not-a-channel')).toBe(0);
});
