import { beforeEach, expect, test, vi } from 'vitest';
import {
  findKindNodeConnection,
  getKindNodeConnectionEnv,
  refreshKindNodeConnection,
} from '../../main/podman/connection';
import { execPromise } from '../../main/podman/podman-desktop/podman-cli';
import { isMac } from '../../main/podman/podman-desktop/util';

vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/podman/podman-desktop/podman-cli', () => ({
  execPromise: vi.fn(),
  getPodmanCli: () => 'podman',
}));
vi.mock('../../main/podman/podman-desktop/util', () => ({
  isMac: vi.fn(),
  isWindows: () => false,
}));

// The connections from a Mac that still has NiceNode's machine as default.
const connections = [
  { Name: 'kindnode-machine', Default: false },
  { Name: 'kindnode-machine-root', Default: false },
  { Name: 'nicenode-machine', Default: false },
  { Name: 'nicenode-machine-root', Default: true },
];

beforeEach(() => {
  vi.mocked(isMac).mockReturnValue(true);
});

test('uses KindNode’s root connection even when another one is the default', async () => {
  vi.mocked(execPromise).mockResolvedValue(JSON.stringify(connections));
  await refreshKindNodeConnection();
  expect(execPromise).toHaveBeenCalledWith(
    'podman',
    ['system', 'connection', 'list', '--format', 'json'],
    expect.objectContaining({ shell: false }),
  );
  expect(getKindNodeConnectionEnv()).toEqual({
    CONTAINER_CONNECTION: 'kindnode-machine-root',
  });
});

test('falls back to Podman’s default when KindNode has no machine yet', async () => {
  vi.mocked(execPromise).mockResolvedValue(
    JSON.stringify([{ Name: 'nicenode-machine-root', Default: true }]),
  );
  await refreshKindNodeConnection();
  expect(getKindNodeConnectionEnv()).toEqual({});
});

test('prefers the root connection and accepts a rootless-only machine', () => {
  expect(findKindNodeConnection(connections)).toBe('kindnode-machine-root');
  expect(findKindNodeConnection([{ Name: 'kindnode-machine' }])).toBe(
    'kindnode-machine',
  );
});

test('leaves Linux on Podman’s default', async () => {
  vi.mocked(isMac).mockReturnValue(false);
  vi.mocked(execPromise).mockClear();
  expect(await refreshKindNodeConnection()).toBeUndefined();
  expect(execPromise).not.toHaveBeenCalled();
});
