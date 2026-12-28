import { getKindNodeConnectionEnv } from './connection';
import { getInstallationPath } from './podman-desktop/podman-cli';

/**
 * In production(packaged) mode, applications don't have access to the 'user'
 * path like brew
 * @returns process.env with env.PATH set to installed podman location and,
 * on macOS and Windows, Podman pointed at KindNode's own machine
 */
export const getPodmanEnvWithPath = () => {
  return {
    ...process.env,
    PATH: getInstallationPath(),
    ...getKindNodeConnectionEnv(),
  };
};
