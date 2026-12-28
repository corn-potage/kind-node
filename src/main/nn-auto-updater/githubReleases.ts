import { spawnSync } from 'node:child_process';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import semver from 'semver';
import { downloadFile } from '../downloadFile';
import { getNNDirPath } from '../files';
import logger from '../logger';
import {
  type PackageManager,
  type PackageType,
  findPackageManager,
  findPackageType,
} from './findPackageManager';
import type { AppUpdaterEvents } from './main';

const repo = 'corn-potage/kind-node';

let latestDownloadFilePath = '';

type GithubAsset = { name: string; size: number; browser_download_url: string };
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

// downloadFile reuses a file that exists, so remove one left by an interrupted download
const removePartialDownload = async (asset: GithubAsset) => {
  const filePath = path.join(getNNDirPath(), asset.name);
  const fileStats = await stat(filePath).catch((): null => null);
  if (fileStats && fileStats.size !== asset.size) {
    logger.info(`Removing incomplete download: ${filePath}`);
    await rm(filePath);
  }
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

    await removePartialDownload(asset);
    latestDownloadFilePath = await downloadFile(
      asset.browser_download_url,
      getNNDirPath(),
    );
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

const wrapSudo = () => {
  const installComment = `"${app.name} would like to update"`;
  const sudo = spawnSyncLog(
    'which gksudo || which kdesudo || which pkexec || which beesu',
  );
  const command = [sudo];
  if (/kdesudo/i.test(sudo)) {
    command.push('--comment', installComment);
    command.push('-c');
  } else if (/gksudo/i.test(sudo)) {
    command.push('--message', installComment);
  } else if (/pkexec/i.test(sudo)) {
    command.push('--disable-internal-agent');
  }
  return command.join(' ');
};

const spawnSyncLog = (cmd: string, args: string[] = [], env = {}): string => {
  logger.info(`Executing: ${cmd} with args: ${args}`);
  const response = spawnSync(cmd, args, {
    env: { ...process.env, ...env },
    encoding: 'utf-8',
    shell: true,
  });
  if (response.error) throw response.error;
  if (response.status !== 0) {
    throw new Error(
      `Update command failed (${response.signal ?? response.status}).`,
    );
  }
  return response.stdout.trim();
};

export const quitAndInstall = async () => {
  logger.info('quitAndInstall called');
  // add quit handler, call quit, install in quitHandler

  // sudo dpkg -i /latestDownloadFilePath
  const sudo = wrapSudo();
  logger.info(`sudo cmd  ${sudo}`);
  const wrapper = /pkexec/i.test(sudo) ? '' : `"`;
  if (localPackageManager === null) {
    localPackageManager = await findPackageManager();
    if (localPackageManager === null) {
      throw new Error(
        'Local supported package manager not found. Only dpkg, yum, dnf and zypper currently supported.',
      );
    }
  }
  logger.info(`Using release package manager : ${localPackageManager}`);
  let cmd = null;
  if (localPackageManager === 'dpkg') {
    cmd = [
      'dpkg',
      '-i',
      latestDownloadFilePath,
      '||',
      'apt-get',
      'install',
      '-f',
      '-y',
    ];
  } else if (localPackageType === 'rpm') {
    if (localPackageManager === 'dnf' || localPackageManager === 'yum') {
      cmd = [
        localPackageManager,
        '-y',
        'remove',
        `'${app.name}'`,
        ';',
        localPackageManager,
        '-y',
        'install',
        latestDownloadFilePath,
      ];
    } else {
      // zypper
      cmd = [
        localPackageManager,
        'remove',
        '-y',
        `'${app.name}'`,
        ';',
        localPackageManager,
        'clean',
        '--all',
        ';',
        localPackageManager,
        '--no-refresh',
        'install',
        '--allow-unsigned-rpm',
        '-y',
        '-f',
        latestDownloadFilePath,
      ];
    }
  }
  logger.info(`quitAndInstall cmd: ${cmd.join(' ')}`);
  spawnSyncLog(sudo, [
    `${wrapper}/bin/bash`,
    '-c',
    `'${cmd.join(' ')}'${wrapper}`,
  ]);
  //if (options.isForceRunAfter) {
  logger.info('quitAndInstall install done. relaunching ');
  app.relaunch();
  app.quit();
  //}
  // app.restart();
};

console.log('CACHE DIR (sessionData): ', app.getPath('sessionData'));
console.log('TEMP DIR: ', app.getPath('temp'));
