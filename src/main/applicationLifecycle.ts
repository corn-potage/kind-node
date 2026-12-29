import { app } from 'electron';
import {
  initialize as initializeNodes,
  onResume as resumeNodes,
} from './lifecycleStartup';
import logger from './logger';
import {
  setNodeStartsBlocked,
  waitForRuntimeMaintenance,
} from './nodeOperations';
import { stopClientsForShutdown } from './nodePackageManager';
import { isMac, isWindows } from './platform';
import { stopMachineIfCreated } from './podman/machine';

import { QUIT_TIMEOUT_MS } from './containers/shutdown';

type LifecycleDependencies = {
  initializeNodes: () => Promise<void>;
  resumeNodes: () => Promise<void>;
  stopClients: (onSettled?: () => void) => Promise<boolean>;
  stopRuntime: () => Promise<void>;
  blockNodeStarts: (blocked: boolean) => void;
  quitApp: () => void;
};

export const createApplicationLifecycle = (
  dependencies: LifecycleDependencies,
  timeoutMs = QUIT_TIMEOUT_MS,
) => {
  let powerWork = Promise.resolve();
  let powerState: 'active' | 'suspended' | 'resuming' = 'active';
  let powerTransition = 0;
  let quitWork: Promise<void> | undefined;
  let exitAllowed = false;

  const queuePowerWork = (action: string, work: () => Promise<void>) => {
    powerWork = powerWork.then(work).catch((error) => {
      logger.error(`Unable to ${action}.`, error);
    });
    return powerWork;
  };

  const initialize = () =>
    queuePowerWork('initialize nodes', async () => {
      if (!quitWork) await dependencies.initializeNodes();
    });

  const suspend = () => {
    if (quitWork || powerState === 'suspended') return powerWork;
    powerState = 'suspended';
    powerTransition += 1;
    dependencies.blockNodeStarts(true);
    return queuePowerWork('stop clients for suspend', async () => {
      if (quitWork) return;
      if (!(await dependencies.stopClients())) {
        logger.error('Some clients did not stop before suspend.');
      }
    });
  };

  const resume = () => {
    if (quitWork || powerState === 'resuming') return powerWork;
    powerState = 'resuming';
    const transition = ++powerTransition;
    return queuePowerWork('reconcile clients after resume', async () => {
      if (transition !== powerTransition) return;
      // Reopen starts only after any suspend work has finished.
      powerState = 'active';
      if (quitWork) return;
      dependencies.blockNodeStarts(false);
      await dependencies.resumeNodes();
    });
  };

  const prepareToQuit = async (
    forUpdate: boolean,
    stoppingClients: Promise<boolean>,
  ) => {
    let stage = 'stopping clients';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    try {
      await Promise.race([
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error(`Shutdown timed out while ${stage}.`));
          }, timeoutMs);
        }),
        (async () => {
          const stopped = await stoppingClients;
          if (timedOut) return;
          if (!stopped) throw new Error('Some clients could not be stopped.');
          stage = 'waiting for startup or power transition';
          await powerWork;
          if (timedOut) return;
          // Leave the runtime available for the updated app to reconnect.
          if (!forUpdate) {
            stage = 'stopping the container runtime';
            await dependencies.stopRuntime();
          }
        })(),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  const requestQuit = (installUpdate?: () => void | Promise<void>) => {
    if (quitWork) return quitWork;
    dependencies.blockNodeStarts(true);
    // Recovery must not wait on a stalled sibling package. Reconcile once
    // immediately on abort, then again as each outstanding lock is released.
    let updateAborted = false;
    const recoverClients = () => {
      if (updateAborted && !quitWork && powerState === 'active') void resume();
    };
    const stoppingClients = Promise.resolve().then(() =>
      dependencies.stopClients(installUpdate ? recoverClients : undefined),
    );
    quitWork = Promise.resolve()
      .then(async () => {
        try {
          await prepareToQuit(installUpdate !== undefined, stoppingClients);
        } catch (error) {
          logger.error('Application shutdown did not complete cleanly.', error);
          if (installUpdate) throw error;
        }
        exitAllowed = true;
        if (installUpdate) await installUpdate();
        else dependencies.quitApp();
      })
      .catch((error) => {
        exitAllowed = false;
        quitWork = undefined;
        dependencies.blockNodeStarts(powerState === 'suspended');
        if (installUpdate) {
          updateAborted = true;
          recoverClients();
        }
        throw error;
      });
    return quitWork;
  };

  return {
    initialize,
    suspend,
    resume,
    requestQuit,
    isExitAllowed: () => exitAllowed,
  };
};

export const applicationLifecycle = createApplicationLifecycle({
  initializeNodes,
  resumeNodes,
  stopClients: async (onSettled) => {
    await waitForRuntimeMaintenance();
    return stopClientsForShutdown(onSettled);
  },
  stopRuntime: async () => {
    if (isMac() || isWindows()) await stopMachineIfCreated();
  },
  blockNodeStarts: setNodeStartsBlocked,
  quitApp: () => app.quit(),
});
