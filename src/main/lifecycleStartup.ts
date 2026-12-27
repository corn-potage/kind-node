import { startMonitoring } from './containers/containerMonitoring';
import { getContainerRuntime } from './containers/runtime';
import logger from './logger';
import { initialize as initNodeLibrary } from './nodeLibraryManager';
import { migrateRunningStandaloneNodes, reconcileNodes } from './nodeManager';
import { areNodeStartsBlocked } from './nodeOperations';
import {
  restartNodePackagesNotStoppedByUser,
  restartStandaloneClientsStoppedByShutdown,
} from './nodePackageManager';
import { reconcileNodePackages } from './nodePackageStatus';
import { recoverNodeOperations } from './operationRecovery';

/**
 * Brings stored node state in line with the containers and restarts the
 * packages that were running before, in this order: runtime readiness,
 * container inspection and reconciliation, monitoring, then restart of the
 * packages the user didn't stop. Packages the user stopped stay stopped.
 */
export const reconcileAndRestartNodes = async () => {
  if (areNodeStartsBlocked()) return false;
  const isRuntimeReady = await getContainerRuntime().prepare();
  if (areNodeStartsBlocked()) return false;
  await recoverNodeOperations(isRuntimeReady);
  if (areNodeStartsBlocked()) return false;
  await reconcileNodes(isRuntimeReady);
  if (areNodeStartsBlocked()) return false;
  reconcileNodePackages();
  startMonitoring(isRuntimeReady);
  if (isRuntimeReady) {
    await Promise.all([
      restartNodePackagesNotStoppedByUser(),
      restartStandaloneClientsStoppedByShutdown(),
      migrateRunningStandaloneNodes(),
    ]);
  } else {
    logger.info(
      `${getContainerRuntime().displayName} is not ready. Not restarting nodes.`,
    );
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
