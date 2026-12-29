import os from 'node:os';
import type { PodmanActionResult } from '../../common/ipc';
import logger from '../logger';
import * as platform from '../platform';
import { delay } from '../util/delay';
import { refreshKindNodeConnection } from './connection';
import { startMachineIfCreated } from './machine';

import {
  isPodmanInstalled,
  isPodmanRunning,
  isPodmanStarting,
  runCommand as runPodmanCommand,
} from './podman';

const KINDNODE_MACHINE_NAME = 'kindnode-machine';

export const startOnMac = async (): Promise<any> => {
  logger.info('Podman startOnMac...');
  try {
    // Get computer cpu count and total memory size
    // Same values as `sysctl -n hw.ncpu hw.memsize`, without running a shell
    let cpuCount = os.cpus().length;
    // qemu requires extra properties if cpu > 8
    // https://github.com/utmapp/UTM/commit/a358d5c62dccded2e471a67e750e03b3c40fcc43
    cpuCount = cpuCount < 8 ? cpuCount : 8;
    const memoryBytes = os.totalmem();
    let memoryMBs = Math.floor(memoryBytes / (1024 * 1024));
    // cap vm memory at 60GB, seems there is a qemu limitation around 64GB
    if (memoryMBs > 60000) {
      memoryMBs = 60000;
    }

    // todo: change volumes and disk-size as node storage paths change?
    // todoo: machine ls command
    //          if machine, yay? if not, start?
    //          name machine kindnode-machine?

    const isKindNodeMachineCreated = await startMachineIfCreated();
    // todo: stop start other machine logic here

    if (!isKindNodeMachineCreated) {
      // Set disk size to 1.5TB for now (ok even though system disk is smaller)
      const diskSize = 1500;
      const home = os.homedir();
      // On macOS, external drives are mounted to /Volumes by default. Other volumes are Podman defaults.
      const command = [
        'machine',
        'init',
        '--rootful',
        '-v',
        `${home}:${home}`,
        '-v',
        '/Volumes:/Volumes',
        '-v',
        '/private:/private',
        '-v',
        '/var/folders:/var/folders',
        '--cpus',
        String(cpuCount),
        '--memory',
        String(memoryMBs),
        '--disk-size',
        String(diskSize),
        '--now',
        KINDNODE_MACHINE_NAME,
      ];
      logger.info(`Podman startOnMac command: ${command.join(' ')}`);
      const machineInitOutput = await runPodmanCommand(command, true);
      logger.info(`Start podman (machine init) output: ${machineInitOutput}`);
      // todoo: validate machine started properly
    }
    logger.info('Podman startOnMac finished.');

    return true;
  } catch (err) {
    logger.error(err);
    logger.info('Unable to start podman.', err);
    return { error: `Unable to start Podman. ${err}` };
  }
};

export const startOnWindows = async (): Promise<any> => {
  try {
    // the first time podman machine init is called, podman will install windows subsystem
    //  linux v2 and then require a restart

    const isKindNodeMachineCreated = await startMachineIfCreated();

    if (!isKindNodeMachineCreated) {
      // todoo?: prompt user for restart?
      // todoo?: save a settings flag to do something on restart?

      // Can't set podman machine hardware resources on Windows. WSL2 scales automatically.
      // (optionally, we could change a wslconfig file)
      const machineInitOutput = await runPodmanCommand([
        'machine',
        'init',
        '--rootful',
        '--now',
        KINDNODE_MACHINE_NAME,
      ]);
      logger.info(`Start podman (machine init) output: ${machineInitOutput}`);
    }

    // todo: wait to verfiy if it was started?
    return true;
  } catch (err) {
    console.log(err);
    logger.error(err);
    logger.info('Unable to start podman.');
    return { error: `Unable to start Podman. ${err}` };
  }
};

const waitForPodmanToFinishStarting = async (maxTime?: number) => {
  logger.info('waitForPodmanToFinishStarting...');
  const startTime = Date.now();
  while (true) {
    if (await isPodmanRunning()) {
      logger.info('waitForPodmanToFinishStarting: Podman is running!');
      return true;
      // Continue with the rest of the code here
    }
    if (maxTime !== undefined && Date.now() - startTime > maxTime) {
      logger.info(
        'waitForPodmanToFinishStarting: Maximum time exceeded, stopping check...',
      );
      return false;
      // Continue with the rest of the code here, if needed
    }
    logger.info(
      'waitForPodmanToFinishStarting: checking again in 5 seconds...',
    );
    await delay(5000);
  }
};
/**
 * Creates a podman machine if one does not exists. Starts
 * the machine. No machine required on Linux.
 */
const startPodman = async (): Promise<PodmanActionResult> => {
  logger.info('Starting podman...');
  await refreshKindNodeConnection();

  if (await isPodmanRunning()) {
    logger.info('startPodman: Podman is already running.');
    return true;
  }
  if (await isPodmanStarting()) {
    // todo: wait for Podman to be started
    logger.info(
      'startPodman: Podman is already starting. Waiting for Podman to be running...',
    );
    // check every 5 seconds, for a total possible time of 3 minutes
    if (!(await waitForPodmanToFinishStarting(3 * 60 * 1000)))
      return { error: 'Timed out waiting for Podman to start.' };

    return true;
  }
  let result;
  if (platform.isMac()) {
    result = await startOnMac();
  } else if (platform.isWindows()) {
    result = await startOnWindows();
  } else {
    // Machine not req'd on Linux
    result = { error: 'Unable to start Podman on this operating system.' };
  }
  // A newly created machine adds its connection.
  await refreshKindNodeConnection();
  logger.info('Finished starting podman. Result:', result);
  return result;
};

/**
 * If podman is installed, starts podman.
 */
export const onStartUp = async () => {
  logger.info('podman.onStartUp() called');
  if (await isPodmanInstalled()) {
    await startPodman();
  }
};

export default startPodman;
