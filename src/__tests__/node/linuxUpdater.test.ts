import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  version: '0.7.0',
  packageType: 'deb',
  downloadFile: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getVersion: () => mocks.version, getPath: () => '/tmp' },
}));
vi.mock('../../main/logger', () => ({ default: { info: vi.fn() } }));
vi.mock('../../main/main', () => ({ setFullQuitForNextQuit: vi.fn() }));
vi.mock('../../main/files', () => ({ getNNDirPath: () => '/does-not-exist' }));
vi.mock('../../main/downloadFile', () => ({
  downloadFile: mocks.downloadFile,
}));
vi.mock('../../main/nn-auto-updater/findPackageManager', () => ({
  findPackageManager: vi.fn(),
  findPackageType: async () => mocks.packageType,
}));

const asset = (name: string) => ({
  name,
  size: 1,
  browser_download_url: `https://example.com/${name}`,
});

const check = async (latestTag: string | null, assetNames: string[] = []) => {
  vi.stubGlobal('fetch', async () =>
    latestTag === null
      ? new Response('{}', { status: 404 })
      : Response.json({
          tag_name: latestTag,
          body: 'notes',
          published_at: '2026-01-01T00:00:00Z',
          assets: assetNames.map(asset),
        }),
  );
  // the module remembers the local package type, so load it again for each check
  vi.resetModules();
  const { checkForUpdates } = await import(
    '../../main/nn-auto-updater/githubReleases'
  );
  const emit = vi.fn();
  await checkForUpdates(emit);
  return emit;
};

describe('Linux updater', () => {
  beforeEach(() => {
    mocks.version = '0.7.0';
    mocks.packageType = 'deb';
    mocks.downloadFile.mockReset().mockResolvedValue('/tmp/file');
    vi.stubGlobal('process', { ...process, arch: 'x64' });
  });

  it.each([
    ['0.7.0', 'v0.10.0'],
    ['0.9.9', 'v1.0.0'],
    ['0.7.0-alpha', 'v0.7.0'],
  ])('updates %s to %s', async (current, latest) => {
    mocks.version = current;
    const emit = await check(latest, ['kind-node_amd64.deb']);
    expect(emit).toHaveBeenLastCalledWith(
      'update-downloaded',
      {},
      'notes',
      latest.slice(1),
      new Date('2026-01-01T00:00:00Z'),
      'https://example.com/kind-node_amd64.deb',
    );
  });

  it.each([
    ['0.7.0', 'v0.7.0'],
    ['0.10.0', 'v0.7.0'],
    ['0.7.0', 'v0.7.0-alpha'],
    ['0.7.0', null],
  ])('does not update %s when the latest is %s', async (current, latest) => {
    mocks.version = current;
    const emit = await check(latest);
    expect(emit.mock.calls).toEqual([['update-not-available']]);
  });

  it.each([
    ['x64', 'deb', 'k_amd64.deb'],
    ['arm64', 'deb', 'k_arm64.deb'],
    ['x64', 'rpm', 'k.x86_64.rpm'],
    ['arm64', 'rpm', 'k.arm64.rpm'],
  ])('downloads the %s %s package', async (arch, packageType, expected) => {
    vi.stubGlobal('process', { ...process, arch });
    mocks.packageType = packageType;
    await check('v0.8.0', [
      'k_arm64.deb',
      'k_amd64.deb',
      'k.arm64.rpm',
      'k.x86_64.rpm',
    ]);
    expect(mocks.downloadFile.mock.calls[0][0]).toBe(
      `https://example.com/${expected}`,
    );
  });

  it('reports an error when no package matches', async () => {
    const emit = await check('v0.8.0', ['k.zip']);
    expect(emit).toHaveBeenLastCalledWith('error', expect.any(Error));
  });
});
