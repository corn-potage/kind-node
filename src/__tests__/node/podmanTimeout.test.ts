import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, expect, test, vi } from 'vitest';
import { execPromise } from '../../main/podman/podman-desktop/podman-cli';
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('../../main/podman/connection', () => ({
  getKindNodeConnectionEnv: () => ({}),
}));
vi.mock('../../main/podman/podman-desktop/util', () => ({
  isMac: () => false,
  isWindows: () => false,
}));
afterEach(() => vi.useRealTimers());
const run = (maxOutputBytes?: number) => {
  vi.useFakeTimers();
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  vi.mocked(spawn).mockReturnValueOnce(
    child as unknown as ReturnType<typeof spawn>,
  );
  return {
    child,
    result: execPromise('podman', ['logs', 'client'], {
      timeout: 100,
      maxOutputBytes,
      shell: false,
    }),
  };
};
test('a timeout is descriptive even with empty output', async () => {
  const { child, result } = run();
  const failed = expect(result).rejects.toThrow('timed out after 100 ms');
  await vi.advanceTimersByTimeAsync(100);
  child.emit('close', null, 'SIGTERM');
  await failed;
  expect(child.kill).toHaveBeenCalledOnce();
});
test('normal completion cancels the deadline', async () => {
  const { child, result } = run();
  child.emit('close', 0, null);
  await expect(result).resolves.toBe('');
  await vi.advanceTimersByTimeAsync(100);
  expect(child.kill).not.toHaveBeenCalled();
});
test('output overflow cancels the deadline before close', async () => {
  const { child, result } = run(2);
  child.stdout.write('abc');
  await expect(result).rejects.toThrow('output exceeded');
  await vi.advanceTimersByTimeAsync(100);
  expect(child.kill).toHaveBeenCalledOnce();
  child.emit('close', null, 'SIGTERM');
});
