import { lt } from 'semver';
import {
  type PodmanActionResult,
  podmanActionSucceeded,
} from '../../common/ipc';
import logger from '../logger';
import {
  areNodeStartsBlocked,
  withRuntimeMaintenance,
} from '../nodeOperations';
import {
  restartNodePackagesNotStoppedByUser,
  restartStandaloneClientsStoppedByShutdown,
  stopClientsForShutdown,
} from '../nodePackageManager';
import install, {
  PODMAN_MIN_VERSION,
  getInstalledPodmanVersion,
} from './install/install';
import { stopMachineIfCreated } from './machine';

const stopClients = async (interrupted: () => boolean) => {
  if (!(await stopClientsForShutdown()))
    throw new Error(
      'Some clients could not be stopped. Podman was left unchanged.',
    );
  if (interrupted()) throw new Error('Podman maintenance interrupted.');
};
export const stopPodmanFromTray = () =>
  withRuntimeMaintenance(async (interrupted) => {
    await stopClients(interrupted);
    if (!(await stopMachineIfCreated()))
      throw new Error('Unable to stop the Podman machine.');
  }).catch((error) => logger.error('Could not stop Podman', error));

export const updatePodman = async (): Promise<PodmanActionResult> => {
  try {
    const result = await withRuntimeMaintenance(async (interrupted) => {
      await stopClients(interrupted);
      // Never remove a machine during an in-place update.
      return install();
    });
    if (podmanActionSucceeded(result) && !areNodeStartsBlocked()) {
      await restartNodePackagesNotStoppedByUser();
      await restartStandaloneClientsStoppedByShutdown();
    }
    return result;
  } catch (error) {
    return { error: String(error) };
  }
};

/**
 * Compares the currently installed version, PODMAN_MIN_VERSION
 * and sends a message to the front-end if an update is required.
 */
export const checkForPodmanUpdate = async () => {
  const installedPodmanVersion = await getInstalledPodmanVersion();
  logger.info(
    `Installed Podman version: ${installedPodmanVersion}, Minimum Podman version required: ${PODMAN_MIN_VERSION}`,
  );
  if (!installedPodmanVersion) {
    // return update (install) required
    return;
  }
  if (lt(installedPodmanVersion, PODMAN_MIN_VERSION)) {
    // return update required
    return updatePodman();
  }
};
