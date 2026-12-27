import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Store from 'electron-store';
import { expect, onTestFinished, vi } from 'vitest';
import { runCommand } from '../../main/podman/podman';
import { podmanRuntime } from '../../main/podman/podmanRuntime';
import { mockFetch } from '../fixtures/http';
import { mockContainerCommands, test } from './fixtures/backend';

vi.mock('../../main/podman/podman', () => ({
  runCommand: vi.fn(),
  isPodmanInstalled: vi.fn(),
  isPodmanRunning: vi.fn(),
}));
vi.mock('../../main/podman/start', () => ({ onStartUp: vi.fn() }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));

test('opens seeded state with the app store and keeps node data separate', async ({
  storage,
}) => {
  const dataDir = join(storage.selectedStorage, 'legacy-node');
  const userNodes = {
    nodeIds: ['legacy-node'],
    nodes: { 'legacy-node': { runtime: { dataDir } } },
  };
  await mkdir(dataDir);
  await writeFile(join(dataDir, 'blockchain-data'), 'fixture');
  await storage.writeConfig({ userNodes });
  expect(new Store({ cwd: storage.userData }).get('userNodes')).toEqual(
    userNodes,
  );
});

test('parses mocked Podman stats without launching a container runtime', async () => {
  const command = 'stats --all --no-stream --no-trunc --format json';
  const commands = mockContainerCommands({
    [command]: JSON.stringify([
      {
        id: 'test-container',
        name: 'test-node',
        cpu_percent: '12.5%',
        mem_percent: '2.5%',
      },
    ]),
  });
  vi.mocked(runCommand).mockImplementationOnce(commands);

  await expect(podmanRuntime.usage()).resolves.toEqual([
    {
      id: 'test-container',
      name: 'test-node',
      cpuPercent: 12.5,
      memoryPercent: 2.5,
    },
  ]);
  expect(commands).toHaveBeenCalledWith(command.split(' '));
  await expect(commands(['rm', 'test-container'])).rejects.toThrow(
    'Unexpected container command',
  );
});

test('returns scripted RPC and HTTP responses and rejects unmatched requests', async () => {
  const fetchMock = mockFetch({
    'POST http://localhost:9545/': async (request) => {
      const body = await request.json();
      expect(body).toEqual({
        id: 'id',
        jsonrpc: '2.0',
        method: 'eth_blockNumber',
        params: [],
      });
      return Response.json({ id: body.id, jsonrpc: '2.0', result: '0x10' });
    },
    'GET http://localhost:5052/eth/v1/node/syncing': () =>
      Response.json({ data: { is_syncing: true } }),
  });
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
  onTestFinished(() => {
    fetchSpy.mockRestore();
  });

  const rpcResponse = await fetch('http://localhost:9545', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'id',
      jsonrpc: '2.0',
      method: 'eth_blockNumber',
      params: [],
    }),
  });
  await expect(rpcResponse.json()).resolves.toEqual({
    id: 'id',
    jsonrpc: '2.0',
    result: '0x10',
  });
  const beaconResponse = await fetch(
    'http://localhost:5052/eth/v1/node/syncing',
  );
  await expect(beaconResponse.json()).resolves.toEqual({
    data: { is_syncing: true },
  });
  await expect(fetch('https://example.invalid')).rejects.toThrow(
    'Unexpected HTTP request',
  );
});
