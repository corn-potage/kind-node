import { afterEach, describe, expect, test, vi } from 'vitest';
import { createApplicationLifecycle } from '../../main/applicationLifecycle';

vi.mock('electron', () => ({ app: {} }));
vi.mock('../../main/lifecycleStartup', () => ({
  initialize: vi.fn(),
  onResume: vi.fn(),
}));
vi.mock('../../main/logger', () => ({
  default: { error: vi.fn() },
}));
vi.mock('../../main/nodePackageManager', () => ({
  stopClientsForShutdown: vi.fn(),
}));
vi.mock('../../main/podman/machine', () => ({}));

const setup = () => {
  const dependencies = {
    initializeNodes: vi.fn(async () => {}),
    resumeNodes: vi.fn(async () => {}),
    stopClients: vi.fn(async (_onSettled?: () => void) => true),
    stopRuntime: vi.fn(async () => {}),
    blockNodeStarts: vi.fn(),
    quitApp: vi.fn(),
  };
  return {
    dependencies,
    lifecycle: createApplicationLifecycle(dependencies, 500),
  };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('application shutdown', () => {
  test('shares overlapping quit requests and stops clients before their runtime', async () => {
    const { dependencies, lifecycle } = setup();
    const stop = Promise.withResolvers<boolean>();
    dependencies.stopClients.mockReturnValue(stop.promise);

    const quit = lifecycle.requestQuit();
    expect(lifecycle.requestQuit()).toBe(quit);
    expect(dependencies.blockNodeStarts).toHaveBeenCalledWith(true);
    await vi.waitFor(() =>
      expect(dependencies.stopClients).toHaveBeenCalledOnce(),
    );
    expect(dependencies.stopRuntime).not.toHaveBeenCalled();
    expect(lifecycle.isExitAllowed()).toBe(false);

    stop.resolve(true);
    await quit;
    expect(lifecycle.isExitAllowed()).toBe(true);
    expect(dependencies.stopRuntime).toHaveBeenCalledBefore(
      dependencies.quitApp,
    );
  });

  test('skips the VM stop if a client fails to stop', async () => {
    const { dependencies, lifecycle } = setup();
    dependencies.stopClients.mockResolvedValue(false);

    await lifecycle.requestQuit();

    expect(dependencies.stopRuntime).not.toHaveBeenCalled();
    expect(dependencies.quitApp).toHaveBeenCalledOnce();
  });

  test('quits on timeout without stopping the VM when a late client stop returns', async () => {
    vi.useFakeTimers();
    const { dependencies, lifecycle } = setup();
    const stop = Promise.withResolvers<boolean>();
    dependencies.stopClients.mockReturnValue(stop.promise);

    const quit = lifecycle.requestQuit();
    await vi.advanceTimersByTimeAsync(500);
    await quit;
    expect(dependencies.quitApp).toHaveBeenCalledOnce();

    stop.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(dependencies.stopRuntime).not.toHaveBeenCalled();
  });

  test('hands off to the installer after clients stop and leaves the runtime available', async () => {
    const { dependencies, lifecycle } = setup();
    const install = vi.fn(() => expect(lifecycle.isExitAllowed()).toBe(true));

    await lifecycle.requestQuit(install);

    expect(dependencies.stopClients).toHaveBeenCalledBefore(install);
    expect(dependencies.stopRuntime).not.toHaveBeenCalled();
    expect(dependencies.quitApp).not.toHaveBeenCalled();
  });

  test('aborts an update on stop failure and allows a retry', async () => {
    const { dependencies, lifecycle } = setup();
    const install = vi.fn();
    dependencies.stopClients.mockResolvedValueOnce(false);

    await expect(lifecycle.requestQuit(install)).rejects.toThrow(
      'could not be stopped',
    );
    expect(install).not.toHaveBeenCalled();
    expect(lifecycle.isExitAllowed()).toBe(false);
    expect(dependencies.blockNodeStarts).toHaveBeenLastCalledWith(false);
    await vi.waitFor(() =>
      expect(dependencies.resumeNodes).toHaveBeenCalledOnce(),
    );

    await lifecycle.requestQuit(install);
    expect(install).toHaveBeenCalledOnce();
  });

  test('reconciles after timed-out stops settle without calling the installer', async () => {
    vi.useFakeTimers();
    const { dependencies, lifecycle } = setup();
    const stop = Promise.withResolvers<boolean>();
    const install = vi.fn();
    dependencies.stopClients.mockImplementation((onSettled) =>
      stop.promise.finally(onSettled),
    );
    const failed = expect(lifecycle.requestQuit(install)).rejects.toThrow(
      'timed out',
    );
    await vi.advanceTimersByTimeAsync(500);
    await failed;
    expect(install).not.toHaveBeenCalled();
    expect(dependencies.resumeNodes).toHaveBeenCalledTimes(1);

    stop.resolve(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(dependencies.resumeNodes).toHaveBeenCalledTimes(2);
  });

  test('reconciles clients if the installer fails after they stopped', async () => {
    const { dependencies, lifecycle } = setup();
    const install = vi.fn().mockRejectedValue(new Error('installer failed'));

    await expect(lifecycle.requestQuit(install)).rejects.toThrow(
      'installer failed',
    );
    await vi.waitFor(() =>
      expect(dependencies.resumeNodes).toHaveBeenCalledOnce(),
    );
    expect(lifecycle.isExitAllowed()).toBe(false);
    expect(dependencies.blockNodeStarts).toHaveBeenLastCalledWith(false);
  });

  test('an intervening quit suppresses a queued resume', async () => {
    const { dependencies, lifecycle } = setup();
    const stop = Promise.withResolvers<boolean>();
    dependencies.stopClients.mockReturnValueOnce(stop.promise);
    const suspend = lifecycle.suspend();
    await vi.waitFor(() =>
      expect(dependencies.stopClients).toHaveBeenCalledOnce(),
    );
    const resume = lifecycle.resume();

    const quit = lifecycle.requestQuit();
    stop.resolve(true);
    await Promise.all([suspend, resume, quit]);

    expect(dependencies.resumeNodes).not.toHaveBeenCalled();
    expect(dependencies.blockNodeStarts).toHaveBeenLastCalledWith(true);
  });
});
