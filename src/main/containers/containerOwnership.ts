import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type Node from '../../common/node';
import { getContainerName } from '../../common/node';
import {
  RETH_DATA_DIRECTORY,
  getExpectedBindSources,
  isReth,
} from './clientQuirks';
import { type ContainerDetails, getContainerRuntime } from './runtime';

/**
 * Decides which containers belong to a node before KindNode stops, replaces
 * or removes them, and whether any container still uses a storage folder.
 * Only containers with a recorded ID, or with the node's name and its data
 * folder mounted, are treated as the node's own.
 */

const resolveMountSource = async (source: string) => {
  try {
    return await realpath(source);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // A VM mount source may only exist inside the VM.
    if (code === 'ENOENT' || code === 'ENOTDIR') return source;
    throw error;
  }
};

const getBindSources = async (details: ContainerDetails): Promise<string[]> => {
  const sources: string[] = [];
  for (const mount of details.mounts) {
    if (!mount.type) {
      throw new Error('Could not read a container mount.');
    }
    if (mount.type !== 'bind') continue;
    if (!mount.source || !path.isAbsolute(mount.source)) {
      throw new Error('Could not verify a container bind mount source.');
    }
    sources.push(await resolveMountSource(mount.source));
  }
  return sources;
};

export const findContainerIds = async (node: Node) => {
  const runtime = getContainerRuntime();
  const containerName = getContainerName(node);
  const knownIds = new Set(node.runtime.processIds ?? []);
  const containers = await runtime.list();
  const recorded = containers.filter(({ id }) => knownIds.has(id));
  const byName = containers.find(({ names }) => names.includes(containerName));
  if (!byName || knownIds.has(byName.id)) {
    return recorded.map(({ id }) => id);
  }
  if (recorded.length > 0) {
    throw new Error(
      `Container name "${containerName}" now refers to a different container.`,
    );
  }

  // A name can be reused. Check the bind source if the saved ID is absent,
  // for example after an interrupted start that did not persist its ID.
  const bindSources = await getBindSources(await runtime.inspect(byName.id));
  const dataDir = await resolveMountSource(node.runtime.dataDir);
  if (
    !getExpectedBindSources(node, dataDir).every((dir) =>
      bindSources.some((source) => path.relative(source, dir) === ''),
    )
  ) {
    throw new Error(
      `Could not establish ownership of container "${containerName}".`,
    );
  }
  return [byName.id];
};

// Earlier Reth specs mounted only the mainnet folder, even on testnets.
// Inspect the actual container before replacement, migration or removal:
// the saved config can already have changed since its last start.
const assertRethStorageMounted = async (node: Node, id: string) => {
  const details = await getContainerRuntime().inspect(id);
  const args = details.command;
  if (!Array.isArray(args) || args[0] !== 'node') {
    throw new Error('Could not verify the Reth container command.');
  }
  const values = (flag: string) =>
    args.flatMap((arg, index) =>
      arg === flag
        ? [args[index + 1]]
        : arg.startsWith(`${flag}=`)
          ? [arg.slice(flag.length + 1)]
          : [],
    );
  const dirs = values('--datadir');
  const chains = values('--chain');
  const mainnet =
    chains.length === 0 || (chains.length === 1 && chains[0] === 'mainnet');
  const target =
    dirs.length === 1
      ? dirs[0]
      : dirs.length === 0 && mainnet
        ? RETH_DATA_DIRECTORY
        : undefined;
  const source = await resolveMountSource(node.runtime.dataDir);
  if (target) {
    for (const mount of details.mounts) {
      if (
        mount.type === 'bind' &&
        mount.destination === target &&
        mount.source &&
        (await resolveMountSource(mount.source)) === source
      )
        return;
    }
  }
  throw new Error(
    'Reth may have its database inside the container. Keep the container and back up its chain data before replacing or removing it.',
  );
};

const getMatchingContainerIds = async (node: Node) => {
  const ids = await findContainerIds(node);
  if (isReth(node)) {
    for (const id of ids) await assertRethStorageMounted(node, id);
  }
  return ids;
};

export const verifyContainerOwnership = async (node: Node) => {
  await getMatchingContainerIds(node);
};

/** A successful runtime query is required even if the node has no saved ID. */
export const removeNodeContainers = async (node: Node) => {
  const runtime = getContainerRuntime();
  const containerIds = await getMatchingContainerIds(node);
  for (const id of containerIds) {
    await runtime.stop(id, { ignoreMissing: true });
  }
  for (const id of containerIds) {
    await runtime.remove(id, { ignoreMissing: true });
  }
  if (containerIds.length > 0 && (await getMatchingContainerIds(node)).length) {
    throw new Error(
      `${runtime.displayName} still lists a container for this node.`,
    );
  }
};

export const assertNodeContainersRemoved = async (node: Node) => {
  if ((await getMatchingContainerIds(node)).length) {
    throw new Error(
      `${getContainerRuntime().displayName} still lists a container for this node.`,
    );
  }
};

const containsPath = (parent: string, child: string) => {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
};

export const assertStorageUnused = async (dataDirs: string[]) => {
  const runtime = getContainerRuntime();
  try {
    const resolved = await Promise.all(dataDirs.map(resolveMountSource));
    for (const { id, names } of await runtime.list()) {
      for (const source of await getBindSources(await runtime.inspect(id))) {
        for (const dir of resolved) {
          if (containsPath(source, dir) || containsPath(dir, source)) {
            throw new Error(
              `Container ${names[0]} still mounts ${source}, which overlaps ${dir}. Remove that mount and retry.`,
            );
          }
        }
      }
    }
  } catch (error) {
    throw new Error(
      `Could not confirm that the selected storage is unused. Check ${runtime.displayName} and retry. ${error instanceof Error ? error.message : error}`,
      { cause: error },
    );
  }
};
