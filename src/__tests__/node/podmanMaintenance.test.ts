import { beforeEach, expect, test, vi } from 'vitest';
import {
  areNodeStartsBlocked,
  assertNodeStartsAllowed,
  setNodeStartsBlocked,
} from '../../main/nodeOperations';
import {
  checkForPodmanUpdate,
  stopPodmanFromTray,
  updatePodman,
} from '../../main/podman/update';
const m = vi.hoisted(() => ({
  stop: vi.fn(),
  machine: vi.fn(),
  install: vi.fn(),
  restore: vi.fn(),
  mac: vi.fn(),
  start: vi.fn(),
  ready: vi.fn(),
  list: vi.fn(),
}));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/nodePackageManager', () => ({
  stopClientsForShutdown: m.stop,
  restoreMaintenanceClients: m.restore,
}));
vi.mock('../../main/podman/install/install', () => ({
  default: m.install,
  PODMAN_MIN_VERSION: '4.3.0',
  getInstalledPodmanVersion: async () => '4.10.0',
}));
vi.mock('../../main/podman/machine', () => ({
  stopMachineIfCreated: m.machine,
  getKindNodeMachine: async () => ({ Running: true }),
  startMachineIfCreated: m.start,
}));
vi.mock('../../main/platform', () => ({ isMac: m.mac }));
vi.mock('../../main/containers/runtime', () => ({
  getContainerRuntime: () => ({ isReady: m.ready, list: m.list }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  setNodeStartsBlocked(false);
  m.stop.mockImplementation(async (_cb, running) => {
    running?.add('geth');
    return true;
  });
  m.ready.mockResolvedValue(true);
  m.restore.mockResolvedValue(true);
  m.start.mockResolvedValue(true);
  m.machine.mockResolvedValue(true);
  m.install.mockResolvedValue(true);
});
test('stop failures prevent both installation and tray shutdown', async () => {
  m.stop.mockResolvedValue(false);
  expect(await updatePodman()).toMatchObject({ error: expect.any(String) });
  const failure = vi.fn();
  await stopPodmanFromTray(failure);
  expect(failure).toHaveBeenCalledOnce();
  expect(m.install).not.toHaveBeenCalled();
  expect(m.machine).not.toHaveBeenCalled();
  expect(areNodeStartsBlocked()).toBe(false);
});
test('updates block starts and restore the snapshot on success and cancellation', async () => {
  m.install.mockImplementationOnce(async () => {
    expect(() => assertNodeStartsAllowed()).toThrow();
    expect(await updatePodman()).toHaveProperty('error');
    return true;
  });
  expect(await updatePodman()).toBe(true);
  expect(m.restore).toHaveBeenCalledWith(new Set(['geth']));
  expect(m.machine).not.toHaveBeenCalled();
  m.install.mockResolvedValueOnce({ error: 'failed' });
  expect(await updatePodman()).toEqual({ error: 'failed' });
  expect(m.restore).toHaveBeenCalledTimes(2);
});
test('maintenance cannot undo a concurrent shutdown', async () => {
  m.stop.mockImplementationOnce(async () => {
    setNodeStartsBlocked(true);
    return true;
  });
  try {
    expect(await updatePodman()).toHaveProperty('error');
    expect(m.install).not.toHaveBeenCalled();
    expect(areNodeStartsBlocked()).toBe(true);
  } finally {
    setNodeStartsBlocked(false);
  }
});
test('4.10 is above 4.3', async () => {
  await checkForPodmanUpdate();
  expect(m.stop).not.toHaveBeenCalled();
});

test('macOS stops the existing VM before install and restores it after a thrown failure', async () => {
  m.mac.mockReturnValue(true);
  m.install.mockRejectedValue(new Error('cancelled'));
  expect(await updatePodman()).toMatchObject({
    error: expect.stringContaining('cancelled'),
  });
  expect(m.machine).toHaveBeenCalledBefore(m.install);
  expect(m.install).toHaveBeenCalledBefore(m.start);
  expect(m.list).toHaveBeenCalledBefore(m.restore);
});
test('failed readiness and shutdown inhibit client restart', async () => {
  m.list.mockRejectedValueOnce(new Error('unavailable'));
  expect(await updatePodman()).toHaveProperty('error');
  expect(m.restore).not.toHaveBeenCalled();
  m.install.mockImplementationOnce(async () => {
    setNodeStartsBlocked(true);
    return true;
  });
  try {
    await updatePodman();
    expect(m.restore).not.toHaveBeenCalled();
  } finally {
    setNodeStartsBlocked(false);
  }
});

test('tray reports a failed machine stop and stays quiet on success', async () => {
  const failure = vi.fn();
  m.machine.mockResolvedValueOnce(false);
  await stopPodmanFromTray(failure);
  expect(failure).toHaveBeenCalledOnce();
  await stopPodmanFromTray(failure);
  expect(failure).toHaveBeenCalledOnce();
});
