import { powerMonitor, powerSaveBlocker } from 'electron';

import { applicationLifecycle } from './applicationLifecycle';
// import { getIsStartOnLogin, watchIsStartOnLogin } from './state/store';
import logger from './logger';

let id: number | undefined;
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
  void applicationLifecycle
    .requestQuit()
    .catch((error) =>
      logger.error('Unable to quit for system shutdown.', error),
    );
};
export const onSuspend = () => {
  logger.info("powerMonitor.on('suspend'). Shutting down nodes.");
  void applicationLifecycle.suspend();
};
export const onResume = () => {
  logger.info('onResume: Starting Podman and previously running nodes.');
  return applicationLifecycle.resume();
};

export const initialize = () => {
  logger.info('Initialize power settings');
  // Electron supports 'shutdown' for Linux and Mac
  // Also called when a user logs out
  // Todo: optionally prompt user, "Are you sure you want to log out? You have running nodes."
  // Electron 26+ has a bug where these have to be set AFTER
  //  app.whenReady()
  // https://github.com/electron/electron/issues/40694
  powerMonitor.on('shutdown', (event?: { preventDefault: () => void }) => {
    // Electron documents this event argument, but its types omit it.
    event?.preventDefault();
    onShutdown();
  });
  powerMonitor.on('suspend', () => {
    onSuspend();
  });
  powerMonitor.on('resume', () => {
    void onResume();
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
