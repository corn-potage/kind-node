import { lt } from 'semver';
import {
  type PodmanActionResult,
  podmanActionSucceeded,
} from '../../common/ipc';
import { getContainerRuntime } from '../containers/runtime';
import logger from '../logger';
import {
  areNodeStartsBlocked,
  withRuntimeMaintenance,
} from '../nodeOperations';
import {
  restoreMaintenanceClients,
  stopClientsForShutdown,
} from '../nodePackageManager';
import { isMac } from '../platform';
import install, {
  PODMAN_MIN_VERSION,
  getInstalledPodmanVersion,
} from './install/install';
import {
  getKindNodeMachine,
  startMachineIfCreated,
  stopMachineIfCreated,
} from './machine';

const stopClients = async (
  interrupted: () => boolean,
  running?: Set<string>,
) => {
  if (!(await stopClientsForShutdown(undefined, running)))
    throw new Error(
      'Some clients could not be stopped. Podman was left unchanged.',
    );
  if (interrupted()) throw new Error('Podman maintenance interrupted.');
};
export const stopPodmanFromTray = (onFailure: () => void) =>
  withRuntimeMaintenance(async (interrupted) => {
    await stopClients(interrupted);
    if (!(await stopMachineIfCreated()))
      throw new Error('Unable to stop the Podman machine.');
  }).catch((error) => {
    logger.error('Could not stop Podman', error);
    onFailure();
  });

const recoverRuntime = async (stoppedMachine: boolean) => {
  try {
    if (stoppedMachine && !(await startMachineIfCreated())) return false;
    const runtime = getContainerRuntime();
    if (!(await runtime.isReady())) return false;
    await runtime.list();
    return true;
  } catch (error) {
    logger.error('Podman is unavailable after maintenance', error);
    return false;
  }
};
export const updatePodman = async (): Promise<PodmanActionResult> => {
  const running = new Set<string>();
  let ready = false;
  let stoppedMachine = false;
  let result: PodmanActionResult;
  try {
    result = await withRuntimeMaintenance(async (interrupted) => {
      try {
        await stopClients(interrupted, running);
        if (isMac()) {
          const machine = await getKindNodeMachine(true);
          if (machine?.Starting)
            throw new Error('Wait for the Podman machine to finish starting.');
          if (machine?.Running) {
            if (!(await stopMachineIfCreated()))
              throw new Error('Could not stop the Podman machine.');
            stoppedMachine = true;
          }
        }
        if (interrupted()) throw new Error('Podman maintenance interrupted.');
        return await install();
      } finally {
        // An installer can fail before changing anything, including when
        // the user declines elevation. Never initialize a new VM here.
        if (!interrupted() && (stoppedMachine || running.size)) {
          ready = await recoverRuntime(stoppedMachine);
        }
      }
    });
  } catch (error) {
    result = { error: String(error) };
  }
  if (!areNodeStartsBlocked() && (running.size || stoppedMachine)) {
    const restored = ready && (await restoreMaintenanceClients(running));
    if (!restored && podmanActionSucceeded(result))
      return {
        error:
          'Podman was updated but client recovery failed. Check Podman and restart the stopped clients.',
      };
  }
  return result;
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
