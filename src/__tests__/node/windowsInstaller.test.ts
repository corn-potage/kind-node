import { expect, it, vi } from 'vitest';
import { downloadFile } from '../../main/downloadFile';
import { execAwait } from '../../main/execHelper';
import installOnWindows from '../../main/podman/install/installOnWindows';
import { getPodmanReleaseSha256 } from '../../main/podman/install/installerIntegrity';

vi.mock('../../main/arch', () => ({ isX86And64bit: () => true }));
vi.mock('../../main/downloadFile', () => ({ downloadFile: vi.fn() }));
vi.mock('../../main/execHelper', () => ({ execAwait: vi.fn() }));
vi.mock('../../main/files', () => ({ getNNDirPath: () => 'C:/KindNode' }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/podman/messageFrontEnd', () => ({
  sendMessageOnDownloadProgress: vi.fn(),
}));
vi.mock('../../main/podman/start', () => ({ startOnWindows: vi.fn() }));
vi.mock('../../main/podman/install/installerIntegrity', () => ({
  getPodmanReleaseSha256: vi.fn(),
}));

it('reports the original Windows checksum error and never launches an installer', async () => {
  vi.mocked(getPodmanReleaseSha256).mockRejectedValueOnce(
    new Error('checksums unavailable'),
  );
  await expect(installOnWindows('5.4.0')).resolves.toEqual({
    error: 'Unable to install Podman. checksums unavailable',
  });
  expect(downloadFile).not.toHaveBeenCalled();
  expect(execAwait).not.toHaveBeenCalled();
});

it.each(['system reboot is required', new Error('system reboot is required')])(
  'preserves reboot guidance for %s',
  async (error) => {
    vi.mocked(getPodmanReleaseSha256).mockResolvedValueOnce('a'.repeat(64));
    vi.mocked(downloadFile).mockResolvedValueOnce('C:/KindNode/podman.exe');
    vi.mocked(execAwait).mockRejectedValueOnce(error);
    await expect(installOnWindows('5.4.0')).resolves.toEqual({
      error: 'Please reboot your computer.',
    });
  },
);
