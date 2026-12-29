import { rm } from 'node:fs/promises';
import { quoteForPosixShell } from '../../../common/commandArgs';
import * as arch from '../../arch';
import { downloadFile } from '../../downloadFile';
import { execAwait } from '../../execHelper';
import { getNNDirPath } from '../../files';
import logger from '../../logger';
import {
  sendMessageOnDownloadProgress,
  sendMessageOnGrantPermissionToInstallPodman,
} from '../messageFrontEnd';
import { startOnMac } from '../start';
import {
  getPodmanReleaseAssetUrl,
  getPodmanReleaseSha256,
  verifyMacPkgSignature,
} from './installerIntegrity';

/**
 * Download podman-arch-verson.pkg, install podman, start podman
 * @param version example: 4.4.3 (without a v prefix)
 */
const installOnMac = async (version: string): Promise<any> => {
  logger.info('Starting podman install...');
  try {
    let assetName;
    if (arch.isArmAnd64bit()) {
      assetName = 'podman-installer-macos-arm64.pkg';
    } else if (arch.isX86And64bit()) {
      assetName = 'podman-installer-macos-amd64.pkg';
    } else {
      return {
        error: 'Unable to install podman. Unknown computer architecture.',
      };
    }
    const downloadUrl = getPodmanReleaseAssetUrl(version, assetName);
    logger.info(`Downloading Podman from url ${downloadUrl}`);
    // Checked against Podman's published checksum, then its signature.
    const sha256 = await getPodmanReleaseSha256(version, assetName);
    const podmanPkgFilePath = await downloadFile(
      downloadUrl,
      getNNDirPath(),
      sendMessageOnDownloadProgress,
      { sha256 },
    );
    await verifyMacPkgSignature(podmanPkgFilePath);
    // todo: wrap
    try {
      const { stdout, stderr } = await execAwait(
        `installer -pkg ${quoteForPosixShell(podmanPkgFilePath)} -target / -verbose`,
        { log: true, sudo: true },
      );
      sendMessageOnGrantPermissionToInstallPodman(true);
      console.log('sudo installer -pkg stdout, stderr', stdout, stderr);
    } catch (installErr) {
      // if user does not enter their password...
      //  installErr = "User did not grant permission"
      sendMessageOnGrantPermissionToInstallPodman(false);
      return {
        error:
          'Unable to install Podman. User denied granting KindNode permission.',
      };
    }
    // start podman app
    const started = await startOnMac();

    // todoo: delete pkg
    await rm(podmanPkgFilePath, { force: true });

    return started;
  } catch (err: any) {
    // console.log(err);
    logger.error(err);
    logger.info('Unable to install podman.');
    return { error: `Unable to install Podman. ${err}` };
  }
};

export default installOnMac;
