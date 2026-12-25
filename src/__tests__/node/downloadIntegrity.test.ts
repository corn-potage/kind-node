import { createHash } from 'node:crypto';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadFile } from '../../main/downloadFile';
import {
  isTrustedPkgSignature,
  parseShasums,
} from '../../main/podman/install/installerIntegrity';

vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));

const body = Buffer.from('installer bytes');
const sha256 = createHash('sha256').update(body).digest('hex');
const url = 'https://github.com/containers/podman/releases/download/v1/p.pkg';
let directory = '';

const serve = (response: () => Response) => {
  const fetchMock = vi.fn(async () => response());
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'kindnode-download-'));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

describe('downloads', () => {
  it('saves a file whose checksum matches, read-only', async () => {
    serve(
      () =>
        new Response(body, { headers: { 'content-length': `${body.length}` } }),
    );
    const filePath = await downloadFile(url, directory, undefined, { sha256 });
    expect(filePath).toBe(path.join(directory, 'p.pkg'));
    expect(await readFile(filePath)).toEqual(body);
    if (process.platform !== 'win32') {
      expect((await stat(filePath)).mode & 0o777).toBe(0o444);
    }
    expect(await readdir(directory)).toEqual(['p.pkg']);
  });

  it('rejects a checksum mismatch and leaves nothing behind', async () => {
    serve(() => new Response('tampered'));
    await expect(
      downloadFile(url, directory, undefined, { sha256 }),
    ).rejects.toThrow('checksum');
    expect(await readdir(directory)).toEqual([]);
  });

  it('rejects failed responses instead of saving an error page', async () => {
    serve(() => new Response('Not Found', { status: 404 }));
    await expect(downloadFile(url, directory)).rejects.toThrow('HTTP 404');
    expect(await readdir(directory)).toEqual([]);
  });

  it('rejects a truncated download', async () => {
    serve(() => new Response(body, { headers: { 'content-length': '999' } }));
    await expect(downloadFile(url, directory)).rejects.toThrow('incomplete');
    expect(await readdir(directory)).toEqual([]);
  });

  it('refuses plain HTTP', async () => {
    await expect(
      downloadFile('http://example.com/p.pkg', directory),
    ).rejects.toThrow('HTTPS');
  });

  it('replaces a cached file that does not match, and reuses one that does', async () => {
    await writeFile(path.join(directory, 'p.pkg'), 'stale or tampered');
    const fetchMock = serve(() => new Response(body));
    await downloadFile(url, directory, undefined, { sha256 });
    expect(await readFile(path.join(directory, 'p.pkg'))).toEqual(body);
    await downloadFile(url, directory, undefined, { sha256 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('Podman installer checks', () => {
  it('reads a checksum from the release shasums file', () => {
    const list = `${'a'.repeat(64)}  podman-installer-macos-arm64.pkg\n${'b'.repeat(64)}  podman-5.4.0-setup.exe\n`;
    expect(parseShasums(list, 'podman-5.4.0-setup.exe')).toBe('b'.repeat(64));
    expect(parseShasums(list, 'missing.pkg')).toBeUndefined();
  });

  const pkgutil = (status: string, signer: string) => `Package "p.pkg":
   Status: ${status}
   Notarization: trusted by the Apple notary service
   Certificate Chain:
    1. ${signer}
       Expires: 2027-01-01 00:00:00 +0000
    2. Developer ID Certification Authority
    3. Apple Root CA
`;

  it('accepts only the Red Hat Developer ID signature', () => {
    const forDistribution =
      'signed by a developer certificate issued by Apple for distribution';
    expect(
      isTrustedPkgSignature(
        pkgutil(
          forDistribution,
          'Developer ID Installer: Red Hat, Inc. (HYSCB8KRL2)',
        ),
      ),
    ).toBe(true);
    expect(
      isTrustedPkgSignature(
        pkgutil(
          forDistribution,
          'Developer ID Installer: Someone Else (ABCDE12345)',
        ),
      ),
    ).toBe(false);
    expect(
      isTrustedPkgSignature(
        pkgutil(
          'signed by a certificate trusted by Mac OS X',
          'Developer ID Installer: Red Hat, Inc. (HYSCB8KRL2)',
        ),
      ),
    ).toBe(false);
    expect(isTrustedPkgSignature('Status: no signature')).toBe(false);
  });
});
