import logger from '../logger';
import { execPromise, getPodmanCli } from './podman-desktop/podman-cli';
import { isMac, isWindows } from './podman-desktop/util';

/** The machine is created with --rootful, so prefer its root connection. */
const KINDNODE_CONNECTIONS = ['kindnode-machine-root', 'kindnode-machine'];

type SystemConnection = { Name?: string };

let kindNodeConnection: string | undefined;

/**
 * Environment that points Podman commands at KindNode's own VM on macOS and
 * Windows, whatever the user's default connection is. Podman's default can
 * be another VM, such as an old NiceNode machine or one made by other tools,
 * which may not be running. Empty until the connection has been found.
 */
export const getKindNodeConnectionEnv = (): Record<string, string> =>
  kindNodeConnection ? { CONTAINER_CONNECTION: kindNodeConnection } : {};

/** Picks KindNode's connection from `podman system connection list`. */
export const findKindNodeConnection = (
  connections: SystemConnection[],
): string | undefined => {
  const names = new Set(connections.map(({ Name }) => Name));
  return KINDNODE_CONNECTIONS.find((name) => names.has(name));
};

/**
 * Looks up KindNode's connection. Call after the machine is created or
 * started. Leaves Podman's default in place on Linux or if none is found.
 */
export const refreshKindNodeConnection = async () => {
  if (!isMac() && !isWindows()) return undefined;
  try {
    const output = await execPromise(
      getPodmanCli(),
      ['system', 'connection', 'list', '--format', 'json'],
      { shell: false, timeout: 15000, maxOutputBytes: 1024 * 1024 },
    );
    const connections: unknown = JSON.parse(output || '[]');
    kindNodeConnection = Array.isArray(connections)
      ? findKindNodeConnection(connections as SystemConnection[])
      : undefined;
  } catch (err) {
    logger.error('Unable to list Podman connections', err);
  }
  logger.info(`Podman connection: ${kindNodeConnection ?? 'default'}`);
  return kindNodeConnection;
};
