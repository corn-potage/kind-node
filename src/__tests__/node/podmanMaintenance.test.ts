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
  packages: vi.fn(),
  standalone: vi.fn(),
}));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/nodePackageManager', () => ({
  stopClientsForShutdown: m.stop,
  restartNodePackagesNotStoppedByUser: m.packages,
  restartStandaloneClientsStoppedByShutdown: m.standalone,
}));
vi.mock('../../main/podman/install/install', () => ({
  default: m.install,
  PODMAN_MIN_VERSION: '4.3.0',
  getInstalledPodmanVersion: async () => '4.10.0',
}));
vi.mock('../../main/podman/machine', () => ({
  stopMachineIfCreated: m.machine,
}));
beforeEach(() => {
  vi.resetAllMocks();
  setNodeStartsBlocked(false);
  m.stop.mockResolvedValue(true);
  m.install.mockResolvedValue(true);
});
test('stop failures prevent both installation and tray shutdown', async () => {
  m.stop.mockResolvedValue(false);
  expect(await updatePodman()).toMatchObject({ error: expect.any(String) });
  await stopPodmanFromTray();
  expect(m.install).not.toHaveBeenCalled();
  expect(m.machine).not.toHaveBeenCalled();
  expect(areNodeStartsBlocked()).toBe(false);
});
test('updates block starts and resume both client kinds only after success', async () => {
  m.install.mockImplementationOnce(async () => {
    expect(() => assertNodeStartsAllowed()).toThrow();
    expect(await updatePodman()).toHaveProperty('error');
    return true;
  });
  expect(await updatePodman()).toBe(true);
  expect(m.packages).toHaveBeenCalledOnce();
  expect(m.standalone).toHaveBeenCalledOnce();
  expect(m.machine).not.toHaveBeenCalled();
  m.install.mockResolvedValueOnce({ error: 'failed' });
  expect(await updatePodman()).toEqual({ error: 'failed' });
  expect(m.packages).toHaveBeenCalledOnce();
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
