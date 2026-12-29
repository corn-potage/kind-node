import { formatCommandForDisplay } from '../../common/commandArgs';
import logger from '../logger';
import { CHANNELS, send } from '../messenger.js';
import { isLinux } from '../platform';
import { redactCommand } from '../util/redact';
import { getKindNodeMachine } from './machine';
import {
  getPodmanCli,
  execPromise as podmanExecPromise,
} from './podman-desktop/podman-cli';

/**
 * Runs podman with an argument array and no shell, so paths and values are
 * passed literally. Sets the env PATH so an installed podman is found.
 * @param args arguments after `podman`
 * @returns stdout (trimmed); rejects with stdout and stderr on failure
 */
export const runCommand = async (args: string[], log?: boolean) => {
  const display = formatCommandForDisplay('podman', args);
  if (log) {
    logger.info(`Running ${redactCommand(display)}`);
  }
  const data = await podmanExecPromise(getPodmanCli(), args, {
    shell: false,
    ...(args[0] === 'logs'
      ? { timeout: 10000, maxOutputBytes: 2 * 1024 * 1024 }
      : {}),
  });
  if (log) {
    logger.info(`${redactCommand(display)} data: ${JSON.stringify(data)}`);
  }
  return data;
};

export const isPodmanInstalled = async () => {
  try {
    // ex. "podman version 4.6.2"
    await runCommand(['--version']);
    return true;
  } catch (err) {
    logger.error(err);
    return false;
  }
};

/**
 * Returns true if the podman machine is `running` on Mac or Win
 * Returns true on Linux if podman is installed
 */
export const isPodmanRunning = async () => {
  if (isLinux() && (await isPodmanInstalled())) {
    return true;
  }
  // A virtual machine or "podman machine" is required for non-linux OS's
  const nnMachine = await getKindNodeMachine();
  return nnMachine?.Running === true;
};

/** Returns true if the podman machine is starting (Mac or Win). */
export const isPodmanStarting = async () => {
  const nnMachine = await getKindNodeMachine();
  return nnMachine?.Starting === true;
};

export const openPodmanModal = async () => {
  send(CHANNELS.openPodmanModal);
};
