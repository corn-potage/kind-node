import { spawnSync } from 'node:child_process';
import { app } from 'electron';
import semver from 'semver';
import { quoteForPosixShell } from '../../common/commandArgs';
import { downloadFile, normalizeSha256, sha256OfFile } from '../downloadFile';
import { getNNDirPath } from '../files';
import logger from '../logger';
import { setFullQuitForNextQuit } from '../main';
import {
  type PackageManager,
  type PackageType,
  findPackageManager,
  findPackageType,
} from './findPackageManager';
import type { AppUpdaterEvents } from './main';

const repo = 'corn-potage/kind-node';

let latestDownloadFilePath = '';
let latestDownloadSha256 = '';

type GithubAsset = {
  name: string;
  size: number;
  browser_download_url: string;
  /** e.g. "sha256:…", computed by GitHub for uploaded release assets */
  digest?: string | null;
};
type GithubRelease = {
  tag_name: string;
  body: string;
  published_at: string;
  assets: GithubAsset[];
};

/** @returns the latest full release, or null if there are none. Pre-releases are not included. */
const getLatestRelease = async (): Promise<GithubRelease | null> => {
  const res = await fetch(
    `https://api.github.com/repos/${repo}/releases/latest`,
  );
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Unable to get the latest release: HTTP ${res.status}`);
  }
  return res.json();
};

// deb and rpm packages use different names for the same architecture
const packageArchs: Record<string, string[]> = {
  x64: ['amd64', 'x86_64'],
  arm64: ['arm64', 'aarch64'],
};

const findAsset = (assets: GithubAsset[], packageType: PackageType) => {
  const archs = packageArchs[process.arch] ?? [];
  return assets.find(({ name }) =>
    archs.some((arch) => name.endsWith(`${arch}.${packageType}`)),
  );
};

const RELEASE_DOWNLOAD_PREFIX = `https://github.com/${repo}/releases/download/`;

/**
 * The SHA-256 GitHub reports for the asset. The release metadata comes
 * from api.github.com over HTTPS, so a file swapped on the way (or a broken
 * download) fails the check. Assets without a digest are not installed.
 */
const getAssetSha256 = (asset: GithubAsset) => {
  const sha256 = normalizeSha256(asset.digest ?? undefined);
  if (!sha256 || !asset.digest?.toLowerCase().startsWith('sha256:')) {
    throw new Error(`The release file ${asset.name} has no SHA-256 digest.`);
  }
  if (!asset.browser_download_url.startsWith(RELEASE_DOWNLOAD_PREFIX)) {
    throw new Error(`The release file ${asset.name} is not hosted on GitHub.`);
  }
  return sha256;
};

let localPackageType: PackageType | null = null;
let localPackageManager: PackageManager | null = null;

export const checkForUpdates = async (
  emit: (event: keyof AppUpdaterEvents, ...args: any[]) => void,
) => {
  try {
    const currentVersion = app.getVersion();
    logger.info(`currentVersion: ${currentVersion}`);
    const release = await getLatestRelease();
    if (release === null) {
      logger.info('No github releases found');
      emit('update-not-available');
      return;
    }
    // remove prefix 'v' from tag_name
    const latestVersion = release.tag_name.replace(/^v/, '');
    logger.info(`latestVersion: ${latestVersion}`);

    if (!semver.gt(latestVersion, currentVersion)) {
      emit('update-not-available');
      return;
    }
    emit('update-available');

    if (localPackageType === null) {
      localPackageType = await findPackageType();
      if (localPackageType === null) {
        throw new Error(
          'Local supported package type not found. Only deb and rpm currently supported.',
        );
      }
    }
    logger.info(`Looking for release package type : ${localPackageType}`);

    const asset = findAsset(release.assets, localPackageType);
    if (!asset) {
      throw new Error('No github release found matching this architecture');
    }
    logger.info(`Found release package: ${asset.name}`);

    const sha256 = getAssetSha256(asset);
    latestDownloadFilePath = await downloadFile(
      asset.browser_download_url,
      getNNDirPath(),
      undefined,
      { sha256, size: asset.size },
    );
    latestDownloadSha256 = sha256;
    logger.info(`latestDownloadFilePath: ${latestDownloadFilePath}`);
    // same arguments as Electron's native autoUpdater event
    emit(
      'update-downloaded',
      {},
      release.body,
      latestVersion,
      new Date(release.published_at),
      asset.browser_download_url,
    );
  } catch (err) {
    emit('error', err);
  }
};

const SUDO_TOOLS = ['gksudo', 'kdesudo', 'pkexec', 'beesu'];

const findSudoTool = () => {
  for (const tool of SUDO_TOOLS) {
    const response = spawnSync('which', [tool], { encoding: 'utf-8' });
    const toolPath = response.stdout?.trim();
    if (response.status === 0 && toolPath) return toolPath;
  }
  return undefined;
};

/** One shell step per array: [command, ...args], quoted for /bin/bash. */
const toScript = (steps: string[][], separator: string) =>
  steps
    .map((step) => step.map((arg) => quoteForPosixShell(arg)).join(' '))
    .join(separator);

/** Builds the install script for the local package manager. */
export const buildInstallScript = (
  packageManager: PackageManager,
  packageType: PackageType | null,
  packagePath: string,
  appName: string,
): string => {
  if (packageManager === 'dpkg') {
    // apt installs the verified local file and resolves its dependencies in
    // one transaction. A successful repair alone would not prove installation.
    return toScript([['apt-get', 'install', '-y', '--', packagePath]], '');
  }
  if (packageType === 'rpm') {
    if (packageManager === 'dnf' || packageManager === 'yum') {
      return toScript(
        [
          [packageManager, '-y', 'remove', appName],
          [packageManager, '-y', 'install', packagePath],
        ],
        '; ',
      );
    }
    // zypper
    return toScript(
      [
        [packageManager, 'remove', '-y', appName],
        [packageManager, 'clean', '--all'],
        [
          packageManager,
          '--no-refresh',
          'install',
          '--allow-unsigned-rpm',
          '-y',
          '-f',
          packagePath,
        ],
      ],
      '; ',
    );
  }
  throw new Error(`Updating with ${packageManager} is not supported.`);
};

/** Arguments for the graphical sudo tool that runs `script` as root. */
export const buildSudoArgs = (
  sudoTool: string,
  script: string,
  appName: string,
) => {
  const message = `${appName} would like to update`;
  const bashCommand = ['/bin/bash', '-c', script];
  if (/kdesudo/i.test(sudoTool)) {
    return ['--comment', message, '-c', toScript([bashCommand], '')];
  }
  if (/gksudo/i.test(sudoTool)) {
    return ['--message', message, toScript([bashCommand], '')];
  }
  if (/pkexec/i.test(sudoTool)) {
    return ['--disable-internal-agent', ...bashCommand];
  }
  return bashCommand;
};

export const quitAndInstall = async () => {
  logger.info('quitAndInstall called');
  if (!latestDownloadFilePath || !latestDownloadSha256) {
    throw new Error('No verified update has been downloaded.');
  }
  // The download folder belongs to the user, so check the file again
  // right before installing it as root.
  if ((await sha256OfFile(latestDownloadFilePath)) !== latestDownloadSha256) {
    throw new Error('The downloaded update changed and was not installed.');
  }
  const sudoTool = findSudoTool();
  if (!sudoTool) {
    throw new Error('No graphical sudo tool (pkexec or similar) was found.');
  }
  if (localPackageManager === null) {
    localPackageManager = await findPackageManager();
    if (localPackageManager === null) {
      throw new Error(
        'Local supported package manager not found. Only dpkg, yum, dnf and zypper currently supported.',
      );
    }
  }
  logger.info(`Using release package manager : ${localPackageManager}`);
  const script = buildInstallScript(
    localPackageManager,
    localPackageType,
    latestDownloadFilePath,
    app.name,
  );
  logger.info(`quitAndInstall script: ${script}`);
  const result = spawnSync(
    sudoTool,
    buildSudoArgs(sudoTool, script, app.name),
    {
      encoding: 'utf-8',
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `The update was not installed: ${result.stderr?.trim() || result.error?.message || `exit ${result.status}`}`,
    );
  }
  logger.info('quitAndInstall install done. relaunching ');
  setFullQuitForNextQuit(true);
  app.relaunch();
  app.quit();
};

console.log('CACHE DIR (sessionData): ', app.getPath('sessionData'));
console.log('TEMP DIR: ', app.getPath('temp'));
