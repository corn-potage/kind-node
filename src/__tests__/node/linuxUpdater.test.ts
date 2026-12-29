import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  relaunch: vi.fn(),
  quit: vi.fn(),
  spawnSync: vi.fn(),
  execFile: vi.fn(),
  version: '0.7.0',
  packageType: 'deb',
  downloadFile: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawnSync: mocks.spawnSync,
  execFile: mocks.execFile,
}));
vi.mock('electron', () => ({
  app: {
    relaunch: mocks.relaunch,
    quit: mocks.quit,
    name: 'KindNode',
    getVersion: () => mocks.version,
    getPath: () => '/tmp',
  },
}));
vi.mock('../../main/logger', () => ({ default: { info: vi.fn() } }));
vi.mock('../../main/files', () => ({ getNNDirPath: () => '/does-not-exist' }));
vi.mock('../../main/downloadFile', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  downloadFile: mocks.downloadFile,
  sha256OfFile: async () => 'a'.repeat(64),
}));
vi.mock('../../main/nn-auto-updater/findPackageManager', () => ({
  findPackageManager: async () => 'dpkg',
  findPackageType: async () => mocks.packageType,
}));

const RELEASES =
  'https://github.com/corn-potage/kind-node/releases/download/v0.8.0';
const DIGEST = `sha256:${'a'.repeat(64)}`;
const asset = (name: string, digest: string | null = DIGEST) => ({
  name,
  size: 1,
  browser_download_url: `${RELEASES}/${name}`,
  digest,
});

const check = async (
  latestTag: string | null,
  assetNames: string[] = [],
  digest: string | null = DIGEST,
) => {
  vi.stubGlobal('fetch', async () =>
    latestTag === null
      ? new Response('{}', { status: 404 })
      : Response.json({
          tag_name: latestTag,
          body: 'notes',
          published_at: '2026-01-01T00:00:00Z',
          assets: assetNames.map((name) => asset(name, digest)),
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
      `${RELEASES}/kind-node_amd64.deb`,
    );
    expect(mocks.downloadFile).toHaveBeenCalledWith(
      `${RELEASES}/kind-node_amd64.deb`,
      '/does-not-exist',
      undefined,
      { sha256: 'a'.repeat(64), size: 1 },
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
    expect(mocks.downloadFile.mock.calls[0][0]).toBe(`${RELEASES}/${expected}`);
  });

  it('propagates a failed Debian install without relaunching or treating a repair as success', async () => {
    mocks.downloadFile.mockResolvedValue('/tmp/k_amd64.deb');
    await check('v0.8.0', ['k_amd64.deb']);
    mocks.spawnSync.mockReturnValue({ status: 0, stdout: '/usr/bin/pkexec' });
    mocks.execFile.mockImplementationOnce((_tool, _args, callback) =>
      callback(new Error('failed'), '', 'installation failed'),
    );
    const { quitAndInstall } = await import(
      '../../main/nn-auto-updater/githubReleases'
    );
    await expect(quitAndInstall()).rejects.toThrow('installation failed');
    expect(mocks.relaunch).not.toHaveBeenCalled();
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  it('refuses a release file without a SHA-256 digest', async () => {
    const emit = await check('v0.8.0', ['kind-node_amd64.deb'], null);
    expect(emit).toHaveBeenLastCalledWith('error', expect.any(Error));
    expect(mocks.downloadFile).not.toHaveBeenCalled();
  });

  it('reports an error when no package matches', async () => {
    const emit = await check('v0.8.0', ['k.zip']);
    expect(emit).toHaveBeenLastCalledWith('error', expect.any(Error));
  });
});

describe('Linux update install command', () => {
  it('installs RPM updates in a single transaction', async () => {
    const { buildInstallScript } = await import(
      '../../main/nn-auto-updater/githubReleases'
    );
    for (const manager of ['dnf', 'yum', 'zypper'] as const) {
      const script = buildInstallScript(
        manager,
        'rpm',
        '/tmp/app.rpm',
        'KindNode',
      );
      expect(script).toContain('install');
      expect(script).not.toMatch(/remove|;/);
    }
  });
  it('quotes the package path and runs bash through pkexec without a shell', async () => {
    const { buildInstallScript, buildSudoArgs } = await import(
      '../../main/nn-auto-updater/githubReleases'
    );
    const script = buildInstallScript(
      'dpkg',
      'deb',
      "/home/a b/it's $(x).deb",
      'KindNode',
    );
    expect(script).toBe("apt-get install -y -- '/home/a b/it'\\''s $(x).deb'");
    expect(buildSudoArgs('/usr/bin/pkexec', script, 'KindNode')).toEqual([
      '--disable-internal-agent',
      '/bin/bash',
      '-c',
      script,
    ]);
    expect(buildSudoArgs('/usr/bin/kdesudo', 'echo hi', 'KindNode')).toEqual([
      '--comment',
      'KindNode would like to update',
      '-c',
      "/bin/bash -c 'echo hi'",
    ]);
  });
});
