import logger from './logger';
import { initialize as initNodeLibrary } from './nodeLibraryManager';
import { reconcileNodes } from './nodeManager';
import { restartNodePackagesNotStoppedByUser } from './nodePackageManager';
import { reconcileNodePackages } from './nodePackageStatus';
import { prepareContainerRuntime, startMonitoring } from './podman/podman';

let isMonitoring = false;

/**
 * Brings stored node state in line with the containers and restarts the
 * packages that were running before, in this order: runtime readiness,
 * container inspection and reconciliation, monitoring, then restart of the
 * packages the user didn't stop. Packages the user stopped stay stopped.
 */
export const reconcileAndRestartNodes = async () => {
  const isRuntimeReady = await prepareContainerRuntime();
  await reconcileNodes(isRuntimeReady);
  reconcileNodePackages();
  if (!isMonitoring) {
    isMonitoring = true;
    startMonitoring(isRuntimeReady);
  }
  if (isRuntimeReady) {
    await restartNodePackagesNotStoppedByUser();
  } else {
    logger.info('Podman is not ready. Not restarting nodes.');
  }
  return isRuntimeReady;
};

/** Called when the computer resumes. */
export const onResume = async () => {
  try {
    await reconcileAndRestartNodes();
  } catch (error) {
    logger.error('Unable to reconcile and restart nodes', error);
  }
};

/** Called on app launch. Loads the node library before reconciling. */
export const initialize = async () => {
  try {
    await initNodeLibrary();
  } catch (error) {
    logger.error('Unable to load the node library', error);
  }
  await onResume();
};
