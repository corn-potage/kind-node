import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type Node from '../../common/node';
import { getContainerName } from '../../common/node';
import { getPodmanCli } from './podman-desktop/podman-cli';
import { getPodmanEnvWithPath } from './podman-env-path';

const executeFile = promisify(execFile);

const runPodman = async (args: string[]) => {
  const { stdout } = await executeFile(getPodmanCli(), args, {
    env: getPodmanEnvWithPath(),
    windowsHide: true,
  });
  return stdout.trim();
};

const listContainers = async () => {
  const result = await runPodman([
    'ps',
    '--all',
    '--no-trunc',
    '--format',
    '{{.ID}} {{.Names}}',
  ]);
  if (!result) return [];

  return result.split('\n').map((line) => {
    const [id, names] = line.trim().split(/\s+/);
    if (!/^[a-f0-9]{64}$/.test(id) || !names) {
      throw new Error('Could not read Podman’s container list.');
    }
    return { id, names: names.split(',') };
  });
};

const findContainerIds = async (node: Node) => {
  const containerName = getContainerName(node);
  const knownIds = new Set(node.runtime.processIds ?? []);
  const containers = await listContainers();
  const recorded = containers.filter(({ id }) => knownIds.has(id));
  const byName = containers.find(({ names }) => names.includes(containerName));
  if (!byName || knownIds.has(byName.id)) {
    return recorded.map(({ id }) => id);
  }
  if (recorded.length > 0) {
    throw new Error(
      `Podman name "${containerName}" now refers to a different container.`,
    );
  }

  // A name can be reused. Check the bind source if the saved ID is absent,
  // for example after an interrupted start that did not persist its ID.
  const bindSources = await getBindSources(byName.id);
  const dataDir = await resolveMountSource(node.runtime.dataDir);
  const expected =
    node.spec.specId === 'hubble'
      ? [path.join(dataDir, 'hub'), path.join(dataDir, 'rocks')]
      : [dataDir];
  if (
    !expected.every((dir) =>
      bindSources.some((source) => path.relative(source, dir) === ''),
    )
  ) {
    throw new Error(
      `Could not establish ownership of Podman container "${containerName}".`,
    );
  }
  return [byName.id];
};

// Earlier Reth specs mounted only the mainnet folder, even on testnets.
// Inspect the actual container before replacement, migration or removal:
// the saved config can already have changed since its last start.
const assertRethStorageMounted = async (node: Node, id: string) => {
  const details = JSON.parse(
    await runPodman(['container', 'inspect', '--format', '{{json .}}', id]),
  );
  const args: string[] = details?.Config?.Cmd;
  if (
    !Array.isArray(args) ||
    args[0] !== 'node' ||
    !args.every((arg) => typeof arg === 'string')
  ) {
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
        ? '/root/.local/share/reth/mainnet'
        : undefined;
  const source = await resolveMountSource(node.runtime.dataDir);
  if (target && Array.isArray(details.Mounts)) {
    for (const mount of details.Mounts) {
      if (
        mount.Type === 'bind' &&
        mount.Destination === target &&
        typeof mount.Source === 'string' &&
        (await resolveMountSource(mount.Source)) === source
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
  if (node.spec.specId === 'reth') {
    for (const id of ids) await assertRethStorageMounted(node, id);
  }
  return ids;
};

export const verifyPodmanContainerOwnership = async (node: Node) => {
  await getMatchingContainerIds(node);
};

/** A successful runtime query is required even if the node has no saved ID. */
export const removePodmanNodeForStorage = async (node: Node) => {
  const containerIds = await getMatchingContainerIds(node);
  for (const id of containerIds) {
    await runPodman(['stop', '--ignore', id]);
  }
  for (const id of containerIds) {
    // Without --force, Podman refuses to remove a running container.
    await runPodman(['container', 'rm', '--ignore', id]);
  }
  if (containerIds.length > 0 && (await getMatchingContainerIds(node)).length) {
    throw new Error('Podman still lists a container for this node.');
  }
};

export const assertPodmanNodeRemoved = async (node: Node) => {
  if ((await getMatchingContainerIds(node)).length) {
    throw new Error('Podman still lists a container for this node.');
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

const getBindSources = async (containerId: string): Promise<string[]> => {
  const mounts: unknown = JSON.parse(
    await runPodman([
      'container',
      'inspect',
      '--format',
      '{{json .Mounts}}',
      containerId,
    ]),
  );
  if (mounts === null) return [];
  if (!Array.isArray(mounts)) {
    throw new Error('Could not read Podman’s container mounts.');
  }
  const sources: string[] = [];
  for (const mount of mounts) {
    if (typeof mount?.Type !== 'string') {
      throw new Error('Could not read a Podman container mount.');
    }
    if (mount.Type !== 'bind') continue;
    if (typeof mount.Source !== 'string' || !path.isAbsolute(mount.Source)) {
      throw new Error('Could not verify a Podman bind mount source.');
    }
    sources.push(await resolveMountSource(mount.Source));
  }
  return sources;
};

export const assertPodmanStorageUnused = async (dataDirs: string[]) => {
  try {
    for (const { id, names } of await listContainers()) {
      for (const source of await getBindSources(id)) {
        for (const dir of dataDirs) {
          if (containsPath(source, dir) || containsPath(dir, source)) {
            throw new Error(
              `Podman container ${names[0]} still mounts ${source}, which overlaps ${dir}. Remove that mount and retry.`,
            );
          }
        }
      }
    }
  } catch (error) {
    throw new Error(
      `Could not confirm that the selected storage is unused. Check Podman and retry. ${error instanceof Error ? error.message : error}`,
      { cause: error },
    );
  }
};
