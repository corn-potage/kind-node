import { randomUUID } from 'node:crypto';
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { expect, vi } from 'vitest';
import {
  checkAndOrCreateDir,
  createNodeStorage,
  getNodesDirPath,
} from '../../main/files';
import {
  createManagedStorage,
  removeManagedStorage,
} from '../../main/managedStorage';
import { test } from './fixtures/backend';

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/logger', () => ({ default: { info: vi.fn() } }));

test('creates the default storage root when the first-run picker passes it explicitly', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const owned = await createNodeStorage(randomUUID(), getNodesDirPath());
  expect(owned.storageOwnership.parentPath).toBe(
    await realpath(getNodesDirPath()),
  );
  expect((await stat(owned.dataDir)).isDirectory()).toBe(true);
});

test('creates private directories and leaves the modes of existing folders alone', async ({
  storage,
}) => {
  const autoStartDir = path.join(storage.userData, 'autostart');
  const existingDir = path.join(storage.selectedStorage, 'existing folder');
  await mkdir(existingDir, { mode: 0o750 });
  if (process.platform !== 'win32') await chmod(existingDir, 0o750);
  const original = await stat(existingDir);
  await checkAndOrCreateDir(existingDir);
  await checkAndOrCreateDir(autoStartDir);
  expect((await stat(existingDir)).mode).toBe(original.mode);
  if (process.platform !== 'win32') {
    expect((await stat(autoStartDir)).mode & 0o777).toBe(0o700);
  }
  const file = path.join(storage.userData, 'existing file');
  await writeFile(file, 'contents');
  await expect(checkAndOrCreateDir(file)).rejects.toThrow();
  expect(await readFile(file, 'utf8')).toBe('contents');
});

test('allocates unique private children in an existing custom folder', async ({
  storage,
}) => {
  const parent = await realpath(storage.selectedStorage);
  const firstId = randomUUID();
  const secondId = randomUUID();
  const [first, second] = await Promise.all([
    createManagedStorage(firstId, storage.selectedStorage),
    createManagedStorage(secondId, storage.selectedStorage),
  ]);
  expect(first.storageOwnership.parentPath).toBe(parent);
  expect(path.dirname(first.dataDir)).toBe(parent);
  expect(path.dirname(second.dataDir)).toBe(parent);
  expect(first.dataDir).not.toBe(second.dataDir);
  if (process.platform !== 'win32') {
    const firstEntry = await stat(first.dataDir);
    expect(firstEntry.mode & 0o777).toBe(0o700);
    expect(firstEntry.uid).toBe(process.getuid?.());
    const marker = path.join(
      parent,
      `.${path.basename(first.dataDir)}.owner.json`,
    );
    expect((await stat(marker)).mode & 0o777).toBe(0o600);
  }
  const file = path.join(first.dataDir, 'existing data');
  await writeFile(file, 'contents');
  await expect(
    createManagedStorage(firstId, storage.selectedStorage),
  ).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await readFile(file, 'utf8')).toBe('contents');
});

test('protects root, home, and unrelated directories even with managed metadata', async ({
  storage,
}) => {
  const id = randomUUID();
  const owned = await createManagedStorage(id, storage.selectedStorage);
  for (const dataDir of [
    path.parse(owned.dataDir).root,
    storage.userData,
    storage.selectedStorage,
  ]) {
    await expect(
      removeManagedStorage(id, { ...owned, dataDir }, [], []),
    ).rejects.toThrow('recorded location');
  }
  await expect(
    removeManagedStorage(id, owned, [owned.dataDir], []),
  ).rejects.toThrow('protected system folder');
  await expect(
    removeManagedStorage(id, owned, [], [storage.selectedStorage]),
  ).rejects.toThrow('shares storage');
  await expect(
    removeManagedStorage(id, owned, [], [path.join(owned.dataDir, 'child')]),
  ).rejects.toThrow('shares storage');
});

test('legacy state retains its original storage and cannot acquire ownership implicitly', async ({
  storage,
}) => {
  const id = randomUUID();
  const legacyDir = path.join(storage.selectedStorage, 'ethereum-1708214600');
  await mkdir(legacyDir, { mode: 0o750 });
  const original = await stat(legacyDir);
  const database = path.join(legacyDir, 'chain.db');
  await writeFile(database, 'legacy chain');
  const legacyState = { runtime: { dataDir: legacyDir } };
  await storage.writeConfig(legacyState);

  const restored = JSON.parse(
    await readFile(path.join(storage.userData, 'config.json'), 'utf8'),
  );
  await expect(
    removeManagedStorage(id, restored.runtime, [], []),
  ).rejects.toThrow('no ownership record');
  expect(await readFile(database, 'utf8')).toBe('legacy chain');
  expect((await stat(legacyDir)).mode).toBe(original.mode);
});

test('refuses to delete a replacement directory with the original ownership marker', async ({
  storage,
}) => {
  const id = randomUUID();
  const owned = await createManagedStorage(id, storage.selectedStorage);
  await rename(owned.dataDir, path.join(storage.selectedStorage, 'moved'));
  await mkdir(owned.dataDir);
  const unrelated = path.join(owned.dataDir, 'other.db');
  await writeFile(unrelated, 'other');
  await expect(removeManagedStorage(id, owned, [], [])).rejects.toThrow(
    'no longer the managed directory',
  );
  expect(await readFile(unrelated, 'utf8')).toBe('other');
});

test.skipIf(process.platform === 'win32')(
  'rejects symlink replacements and references that alias owned storage',
  async ({ storage }) => {
    const id = randomUUID();
    const owned = await createManagedStorage(id, storage.selectedStorage);
    const alias = path.join(storage.userData, 'alias');
    await symlink(owned.dataDir, alias, 'dir');
    await expect(
      removeManagedStorage(id, owned, [], [path.join(alias, 'child')]),
    ).rejects.toThrow('shares storage');

    const moved = path.join(storage.selectedStorage, 'moved');
    const unrelated = path.join(storage.userData, 'keep.db');
    await writeFile(unrelated, 'keep');
    await rename(owned.dataDir, moved);
    await symlink(storage.userData, owned.dataDir, 'dir');
    await expect(removeManagedStorage(id, owned, [], [])).rejects.toThrow(
      'no longer the managed directory',
    );
    expect(await readFile(unrelated, 'utf8')).toBe('keep');
  },
);

test.skipIf(process.platform === 'win32')(
  'deletes an owned directory without following symlinks inside it',
  async ({ storage }) => {
    const id = randomUUID();
    const owned = await createManagedStorage(id, storage.selectedStorage);
    const unrelated = path.join(storage.userData, 'keep.db');
    await writeFile(unrelated, 'keep');
    await symlink(storage.userData, path.join(owned.dataDir, 'outside'), 'dir');
    await removeManagedStorage(id, owned, [storage.userData], []);
    expect(await readdir(storage.selectedStorage)).toEqual([]);
    expect(await readFile(unrelated, 'utf8')).toBe('keep');
  },
);

test('retries after data or marker removal completed on a previous attempt', async ({
  storage,
}) => {
  const id = randomUUID();
  const owned = await createManagedStorage(id, storage.selectedStorage);
  await rm(owned.dataDir, { recursive: true });
  expect(await readdir(storage.selectedStorage)).toHaveLength(1);
  await removeManagedStorage(id, owned, [], []);
  await removeManagedStorage(id, owned, [], []);
  expect(await readdir(storage.selectedStorage)).toEqual([]);
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'keeps ownership evidence when data cannot be removed and allows a retry',
  async ({ storage }) => {
    const id = randomUUID();
    const owned = await createManagedStorage(id, storage.selectedStorage);
    const file = path.join(owned.dataDir, 'chain.db');
    await writeFile(file, 'chain data');
    await chmod(owned.dataDir, 0o500);
    try {
      await expect(
        removeManagedStorage(id, owned, [], []),
      ).rejects.toMatchObject({
        code: 'EACCES',
      });
      expect(await readFile(file, 'utf8')).toBe('chain data');
      expect(await readdir(storage.selectedStorage)).toHaveLength(2);
    } finally {
      await chmod(owned.dataDir, 0o700);
    }
    await removeManagedStorage(id, owned, [], []);
    expect(await readdir(storage.selectedStorage)).toEqual([]);
  },
);
