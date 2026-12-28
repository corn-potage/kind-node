import { constants, type BigIntStats } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  stat,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import type { NodeId, NodeRuntime } from '../common/node';

type Storage = Pick<NodeRuntime, 'dataDir' | 'storageOwnership'>;
type OwnedStorage = Required<Storage>;

type OwnershipMarker = {
  version: 1;
  ownerId: NodeId;
  dataDir: string;
  directoryInode: string;
};

const storageNamePattern =
  /^kindnode-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const getStorageName = (ownerId: NodeId) => {
  const name = `kindnode-${ownerId}`;
  if (!storageNamePattern.test(name)) {
    throw new Error('Invalid KindNode storage identifier.');
  }
  return name;
};

// Keep the marker outside the container's bind mount. It also survives a
// failed recursive removal, so a retry can still verify the directory.
const getMarkerPath = (dataDir: string) =>
  path.join(path.dirname(dataDir), `.${path.basename(dataDir)}.owner.json`);

const isMissing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'ENOENT';

const pathContains = (parent: string, candidate: string) => {
  const relative = path.relative(parent, candidate);
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
};

const readEntry = async (entryPath: string) => {
  try {
    return await lstat(entryPath, { bigint: true });
  } catch (error) {
    if (!isMissing(error)) throw error;
    return undefined;
  }
};

const resolveStorageReference = async (reference: string): Promise<string> => {
  try {
    return await realpath(reference);
  } catch (error) {
    if (!isMissing(error)) throw error;
    // An unavailable drive or a partly deleted directory can still be a
    // reference. Resolve its nearest existing ancestor to find aliases.
    const parent = path.dirname(reference);
    if (parent === reference) throw error;
    return path.join(
      await resolveStorageReference(parent),
      path.basename(reference),
    );
  }
};

export const createManagedStorage = async (
  ownerId: NodeId,
  storageLocation: string,
  onPlanned?: (dataDir: string) => void,
): Promise<OwnedStorage> => {
  if (!path.isAbsolute(storageLocation)) {
    throw new Error('Choose an existing absolute path for node storage.');
  }
  const parentPath = await realpath(storageLocation);
  if (process.platform !== 'win32' && parentPath.includes(':')) {
    throw new Error('Choose a storage folder whose path has no colon.');
  }
  if (process.platform === 'win32' && /[%!]/.test(parentPath)) {
    throw new Error('Choose a storage folder whose path has no % or !.');
  }
  if (
    parentPath.split(path.sep).some((part) => storageNamePattern.test(part))
  ) {
    throw new Error('Choose a folder outside existing KindNode storage.');
  }
  const parent = await stat(parentPath, { bigint: true });
  if (!parent.isDirectory()) {
    throw new Error(`Storage location "${parentPath}" is not a directory.`);
  }

  const dataDir = path.join(parentPath, getStorageName(ownerId));
  onPlanned?.(dataDir);
  // Non-recursive mkdir must fail if anything already uses this name.
  await mkdir(dataDir, { mode: 0o700 });
  try {
    const directory = await lstat(dataDir, { bigint: true });
    if (!directory.isDirectory() || (await realpath(dataDir)) !== dataDir) {
      throw new Error('The new storage path changed during creation.');
    }
    const marker: OwnershipMarker = {
      version: 1,
      ownerId,
      dataDir,
      directoryInode: directory.ino.toString(),
    };
    const markerPath = getMarkerPath(dataDir);
    const markerFile = await open(markerPath, 'wx', 0o600);
    try {
      await markerFile.writeFile(JSON.stringify(marker), 'utf8');
    } catch (error) {
      await unlink(markerPath).catch(() => {});
      throw error;
    } finally {
      await markerFile.close();
    }
    return {
      dataDir,
      storageOwnership: {
        parentPath,
        parentInode: parent.ino.toString(),
        directoryInode: marker.directoryInode,
      },
    };
  } catch (error) {
    // The attempt created this directory. Remove it only while empty.
    await rmdir(dataDir).catch(() => {});
    throw error;
  }
};

export const assertPlannedStorageAbsent = async (
  ownerId: NodeId,
  dataDir: string,
) => {
  const parentPath = path.dirname(dataDir);
  if (
    !path.isAbsolute(dataDir) ||
    path.basename(dataDir) !== getStorageName(ownerId) ||
    (await realpath(parentPath)) !== parentPath ||
    (await readEntry(dataDir)) ||
    (await readEntry(getMarkerPath(dataDir)))
  ) {
    throw new Error(
      `Cannot verify ownership of interrupted storage at "${dataDir}".`,
    );
  }
};

const readOwnershipMarker = async (
  markerPath: string,
  entry: BigIntStats,
): Promise<OwnershipMarker> => {
  if (!entry.isFile() || entry.nlink !== 1n || entry.size > 4096n) {
    throw new Error('The storage ownership marker is invalid.');
  }
  const file = await open(
    markerPath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const opened = await file.stat({ bigint: true });
    if (opened.dev !== entry.dev || opened.ino !== entry.ino) {
      throw new Error('The storage ownership marker changed during review.');
    }
    return JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
};

export const inspectManagedStorage = async (
  ownerId: NodeId,
  { dataDir, storageOwnership }: Storage,
  protectedPaths: string[],
  otherStoragePaths: string[],
) => {
  if (!storageOwnership) {
    throw new Error(
      `KindNode has no ownership record for "${dataDir}". Remove the node with Keep Node Data selected to preserve this folder.`,
    );
  }
  const { parentPath, parentInode, directoryInode } = storageOwnership;
  if (
    !path.isAbsolute(parentPath) ||
    dataDir !== path.join(parentPath, getStorageName(ownerId)) ||
    (await realpath(parentPath)) !== parentPath
  ) {
    throw new Error(`The recorded location for "${dataDir}" has changed.`);
  }
  const parent = await lstat(parentPath, { bigint: true });
  if (!parent.isDirectory() || parent.ino.toString() !== parentInode) {
    throw new Error(`The storage parent "${parentPath}" has changed.`);
  }

  for (const protectedPath of protectedPaths) {
    if (
      pathContains(dataDir, path.resolve(protectedPath)) ||
      pathContains(
        dataDir,
        await resolveStorageReference(path.resolve(protectedPath)),
      )
    ) {
      throw new Error(`"${dataDir}" contains a protected system folder.`);
    }
  }
  for (const otherPath of otherStoragePaths) {
    const absolute = path.resolve(otherPath);
    const canonical = await resolveStorageReference(
      path.isAbsolute(otherPath) ? otherPath : absolute,
    );
    if (
      pathContains(dataDir, absolute) ||
      pathContains(absolute, dataDir) ||
      pathContains(dataDir, canonical) ||
      pathContains(canonical, dataDir)
    ) {
      throw new Error(`Another node shares storage at "${otherPath}".`);
    }
  }

  const directory = await readEntry(dataDir);
  if (
    directory &&
    (!directory.isDirectory() ||
      directory.dev !== parent.dev ||
      directory.ino.toString() !== directoryInode ||
      (await realpath(dataDir)) !== dataDir)
  ) {
    throw new Error(`"${dataDir}" is no longer the managed directory.`);
  }
  const markerPath = getMarkerPath(dataDir);
  const markerEntry = await readEntry(markerPath);
  if (markerEntry) {
    const marker = await readOwnershipMarker(markerPath, markerEntry);
    if (
      marker?.version !== 1 ||
      marker.ownerId !== ownerId ||
      marker.dataDir !== dataDir ||
      marker.directoryInode !== directoryInode
    ) {
      throw new Error(`The ownership marker for "${dataDir}" does not match.`);
    }
  } else if (directory) {
    throw new Error(`The ownership marker for "${dataDir}" is missing.`);
  }
  // The recorded location can be empty after a previous removal attempt.
  return { dataDir, directory, markerPath, markerEntry };
};

const assertNoMountedStorage = async (
  dataDir: string,
  device: bigint,
): Promise<void> => {
  if (process.platform === 'linux') {
    // stat alone cannot identify bind mounts from the same filesystem.
    const mountInfo = await readFile('/proc/self/mountinfo', 'utf8');
    for (const line of mountInfo.trimEnd().split('\n')) {
      const mountPoint = line
        .split(' ')[4]
        ?.replace(/\\([0-7]{3})/g, (_, octal: string) =>
          String.fromCharCode(Number.parseInt(octal, 8)),
        );
      if (mountPoint && pathContains(dataDir, mountPoint)) {
        throw new Error(
          `Unmount "${mountPoint}" before removing node storage.`,
        );
      }
    }
    return;
  }

  for (const entry of await readdir(dataDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const childPath = path.join(dataDir, entry.name);
    const child = await lstat(childPath, { bigint: true });
    if (!child.isDirectory()) continue;
    if (child.dev !== device) {
      throw new Error(`Unmount "${childPath}" before removing node storage.`);
    }
    await assertNoMountedStorage(childPath, device);
  }
};

export const removeManagedStorage = async (
  ownerId: NodeId,
  storage: Storage,
  protectedPaths: string[],
  otherStoragePaths: string[],
) => {
  const { dataDir, directory, markerPath, markerEntry } =
    await inspectManagedStorage(
      ownerId,
      storage,
      protectedPaths,
      otherStoragePaths,
    );
  if (directory) {
    await assertNoMountedStorage(dataDir, directory.dev);
    const current = await readEntry(dataDir);
    if (
      !current?.isDirectory() ||
      current.dev !== directory.dev ||
      current.ino !== directory.ino ||
      (await realpath(dataDir)) !== dataDir
    ) {
      throw new Error(`"${dataDir}" changed before removal.`);
    }
    await rm(dataDir, { recursive: true });
  }
  if (markerEntry) {
    const currentMarker = await readEntry(markerPath);
    if (!currentMarker) return;
    if (
      currentMarker.dev !== markerEntry.dev ||
      currentMarker.ino !== markerEntry.ino
    ) {
      throw new Error(
        `The ownership marker for "${dataDir}" changed during removal.`,
      );
    }
    await unlink(markerPath);
  }
};
