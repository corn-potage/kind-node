import path from 'node:path';
import type Node from '../../common/node';
import {
  type ConfigValuesMap,
  getConfigString,
  getNetwork,
} from '../../common/nodeConfig';

/**
 * Behavior that only applies to particular bundled clients. Keeping it here
 * means the container builders and storage checks stay generic, and the list
 * of exceptions is easy to review when a client is updated or removed.
 * Most of these clients are hidden in v1 but stay supported for existing
 * installations.
 */

/** Farcaster Hubble keeps two databases in separate mounts. */
const HUBBLE_SUBDIRECTORIES = [
  ['hub', '.hub'],
  ['rocks', '.rocks'],
] as const;

/** Folders inside the node's storage that are mounted into the container. */
export const getStorageSubdirectories = (node: Pick<Node, 'spec'>) =>
  node.spec.specId === 'hubble'
    ? HUBBLE_SUBDIRECTORIES.map(([host]) => host)
    : [];

/** Host folder to container path pairs for the node's storage. */
export const getStorageMounts = (
  node: Pick<Node, 'spec'>,
  hostDirectory: string,
  containerDirectory: string,
): { source: string; target: string }[] =>
  node.spec.specId === 'hubble'
    ? HUBBLE_SUBDIRECTORIES.map(([host, container]) => ({
        // Keep the historical string form; path.join would normalize it.
        source: `${hostDirectory}/${host}`,
        target: `${containerDirectory}/${container}`,
      }))
    : [{ source: hostDirectory, target: containerDirectory }];

/** Host folders a running container must mount for the node to own it. */
export const getExpectedBindSources = (
  node: Pick<Node, 'spec'>,
  dataDir: string,
) =>
  node.spec.specId === 'hubble'
    ? HUBBLE_SUBDIRECTORIES.map(([host]) => path.join(dataDir, host))
    : [dataDir];

/**
 * Earlier Reth specs mounted only the mainnet folder, even on testnets.
 * Saved specs from then still need the data directory pinned.
 */
export const RETH_DATA_DIRECTORY = '/root/.local/share/reth/mainnet';
export const isReth = (node: Pick<Node, 'spec'>) => node.spec.specId === 'reth';
export const getClientCommandPrefix = (node: Pick<Node, 'spec'>) =>
  isReth(node) ? ['--datadir', RETH_DATA_DIRECTORY] : [];

/**
 * Geth rejects `--history.chain=postmerge` on networks without pre-Merge
 * history (such as Hoodi). Omit it there so snap sync starts cleanly.
 */
export const getExcludedConfigKeysForNode = (
  specId: string,
  configValuesMap: ConfigValuesMap,
): string[] => {
  if (
    specId === 'geth' &&
    getNetwork(configValuesMap) === 'Hoodi' &&
    getConfigString(configValuesMap, 'historyChain') === 'postmerge'
  ) {
    return ['historyChain'];
  }
  return [];
};

/**
 * Bundled specs may ask for the host user's IDs with `$(id -u):$(id -g)`.
 * Nothing runs a shell, so substitute the values here.
 */
export const expandSpecUserIds = (input: string | undefined) => {
  if (!input) return input;
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  return input
    .replaceAll('$(id -u)', String(uid))
    .replaceAll('$(id -g)', String(gid));
};
