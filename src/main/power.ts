import { powerMonitor, powerSaveBlocker } from 'electron';

import { onResume as reconcileAndRestartNodes } from './lifecycleStartup';
// import { getIsStartOnLogin, watchIsStartOnLogin } from './state/store';
import logger from './logger';
import { onShutDown as shutdownNodes } from './nodePackageManager';

let id: number | undefined;
let suspendShutdown: Promise<void> | undefined;
export const dontSuspendSystem = () => {
  // "Block the system from entering low-power (sleep) mode."
  if (id === undefined) {
    id = powerSaveBlocker.start('prevent-app-suspension');
  }
};

export const allowSuspendSystem = () => {
  if (id) {
    powerSaveBlocker.stop(id);
    id = undefined;
  }
};

export const onShutdown = () => {
  logger.info("powerMonitor.on('shutdown'). Shutting down nodes.");
  void shutdownNodes();
};
export const onSuspend = () => {
  logger.info("powerMonitor.on('suspend'). Shutting down nodes.");
  suspendShutdown = shutdownNodes();
};
export const onResume = async () => {
  logger.info('onResume: Starting Podman and previously running nodes.');
  // A quick wake can arrive while the suspend handler is still stopping nodes.
  await suspendShutdown;
  await reconcileAndRestartNodes();
};

export const initialize = () => {
  logger.info('Initialize power settings');
  // Electron supports 'shutdown' for Linux and Mac
  // Also called when a user logs out
  // Todo: optionally prompt user, "Are you sure you want to log out? You have running nodes."
  // Electron 26+ has a bug where these have to be set AFTER
  //  app.whenReady()
  // https://github.com/electron/electron/issues/40694
  powerMonitor.on('shutdown', () => {
    onShutdown();
  });
  powerMonitor.on('suspend', () => {
    onSuspend();
  });
  powerMonitor.on('resume', () => {
    void onResume().catch((error) =>
      logger.error('Unable to restart nodes after resume.', error),
    );
  });
  powerMonitor.on('on-battery', () => {
    logger.info('PowerChange: On battery!');
  });
  powerMonitor.on('on-ac', () => {
    logger.info('PowerChange: On power!');
  });
};

logger.info(`Is on battery: ${powerMonitor.isOnBatteryPower()}`);
logger.info(`on battery: ${powerMonitor.onBatteryPower}`);

// dontSuspendSystem();
