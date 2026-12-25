import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizeSha256 } from '../../downloadFile';

const executeFile = promisify(execFile);

/** The identity that signs Podman's macOS installer packages. */
export const PODMAN_MAC_INSTALLER_SIGNER =
  'Developer ID Installer: Red Hat, Inc. (HYSCB8KRL2)';

export const getPodmanReleaseAssetUrl = (version: string, assetName: string) =>
  `https://github.com/containers/podman/releases/download/v${encodeURIComponent(version)}/${encodeURIComponent(assetName)}`;

/** Finds `assetName` in a `sha256sum` style list. */
export const parseShasums = (text: string, assetName: string) => {
  for (const line of text.split('\n')) {
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/u.exec(line);
    if (match && match[2] === assetName) return normalizeSha256(match[1]);
  }
  return undefined;
};

/**
 * Reads the SHA-256 of a Podman release asset from the `shasums` file the
 * Podman project publishes with each GitHub release (fetched over HTTPS).
 */
export const getPodmanReleaseSha256 = async (
  version: string,
  assetName: string,
): Promise<string> => {
  const response = await fetch(getPodmanReleaseAssetUrl(version, 'shasums'), {
    redirect: 'follow',
  });
  if (!response.ok) {
    throw new Error(
      `Could not get Podman's checksums: HTTP ${response.status}`,
    );
  }
  const sha256 = parseShasums(await response.text(), assetName);
  if (!sha256) {
    throw new Error(`Podman's checksums don't list ${assetName}.`);
  }
  return sha256;
};

/**
 * Checks `pkgutil --check-signature` output: signed with a Developer ID
 * for distribution, by the expected signer.
 */
export const isTrustedPkgSignature = (
  pkgutilOutput: string,
  expectedSigner = PODMAN_MAC_INSTALLER_SIGNER,
) => {
  const status = /Status:\s*(.+)/u.exec(pkgutilOutput)?.[1]?.trim();
  const leaf = /^\s*1\.\s*(.+?)\s*$/mu.exec(pkgutilOutput)?.[1];
  return (
    status ===
      'signed by a developer certificate issued by Apple for distribution' &&
    leaf === expectedSigner
  );
};

/** Throws unless the macOS package is signed by Podman's publisher. */
export const verifyMacPkgSignature = async (pkgPath: string) => {
  let output: string;
  try {
    ({ stdout: output } = await executeFile('/usr/sbin/pkgutil', [
      '--check-signature',
      pkgPath,
    ]));
  } catch (err) {
    throw new Error('The Podman installer is not signed.', { cause: err });
  }
  if (!isTrustedPkgSignature(output)) {
    throw new Error(
      'The Podman installer is not signed by Red Hat. It was not installed.',
    );
  }
};
