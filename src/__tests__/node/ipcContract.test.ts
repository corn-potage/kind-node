import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, expect, test, vi } from 'vitest';
import { MAIN_CHANNELS, type RendererApi } from '../../common/ipc';

const { exposed, invoke } = vi.hoisted(() => ({
  exposed: {} as { electron?: RendererApi },
  invoke: vi.fn(async (channel: string) => channel),
}));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_key: string, api: RendererApi) => {
      exposed.electron = api;
    },
  },
  ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
}));

beforeAll(async () => {
  await import('../../main/preload');
});

test('the main process handles every channel of the contract, and only those', () => {
  const source = readFileSync(path.resolve('src/main/ipc.ts'), 'utf8');
  const handled = [...source.matchAll(/\bhandle\(\s*'([A-Za-z]+)'/gu)].map(
    ([, channel]) => channel,
  );
  expect(new Set(handled).size).toBe(handled.length);
  expect([...handled].sort()).toEqual([...MAIN_CHANNELS].sort());
});

test('the preload bridge sends each call on its own channel', async () => {
  const api = exposed.electron as RendererApi;
  for (const channel of MAIN_CHANNELS) {
    const call = api[channel] as (...args: unknown[]) => Promise<unknown>;
    await expect(call('node-1')).resolves.toBe(channel);
    expect(invoke).toHaveBeenLastCalledWith(channel, 'node-1');
  }
});
