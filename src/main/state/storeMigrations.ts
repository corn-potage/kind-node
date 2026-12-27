import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

/**
 * Versioned migrations of the saved app state (electron-store's config.json).
 *
 * A launch migrates all pending versions in memory first, validates the
 * result, writes a backup of the file as it was, and only then replaces the
 * saved state. A failure at any step leaves the saved state as it was. The
 * newest backups are kept so a person can restore the previous state.
 *
 * Migrations keep the shapes older KindNode versions read, so going back to
 * an older version keeps working without restoring a backup.
 */

export const STORE_SCHEMA_KEY = 'storeSchemaVersion';

/**
 * Storage folders whose node record is gone but whose data may still be on
 * disk (see state/retainedStorage.ts).
 */
export const RETAINED_STORAGE_KEY = 'retainedStorageV1';
export type RetainedStorage = {
  id: string;
  dataDir: string;
  recordedAtMs: number;
  reason: string;
};
/** Versions before migrations existed. */
export const LEGACY_STORE_SCHEMA = 1;
const BACKUP_LIMIT = 3;

export type StoreData = Record<string, unknown>;
export type MigrationContext = { now: number };

export type StoreMigration = {
  version: number;
  description: string;
  /** Returns the migrated state. May change `data`, which is a copy. */
  migrate: (data: StoreData, context: MigrationContext) => StoreData;
  /** Throws if the migrated state is not what this version expects. */
  validate: (data: StoreData) => void;
};

/** The parts of electron-store (conf) that migrations use. */
export type MigratableStore = {
  readonly path: string;
  store: StoreData;
};

export type StoreMigrationResult =
  | { status: 'current'; version: number }
  | { status: 'newer'; version: number }
  | { status: 'migrated'; from: number; to: number; backupPath: string }
  | { status: 'failed'; from: number; error: Error };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const getStoreSchemaVersion = (data: StoreData) => {
  const version = data[STORE_SCHEMA_KEY];
  return Number.isInteger(version) && (version as number) > 0
    ? (version as number)
    : LEGACY_STORE_SCHEMA;
};

const writeFileDurably = (file: string, contents: string) => {
  const temporary = `${file}.${process.pid}.tmp`;
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    writeSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, file);
};

const backupPrefix = (storePath: string) => `${path.basename(storePath)}.v`;

/** Backups of the saved state, newest first. */
export const listStoreBackups = (storePath: string) => {
  const directory = path.dirname(storePath);
  const prefix = backupPrefix(storePath);
  return readdirSync(directory)
    .filter((name) => name.startsWith(prefix) && name.endsWith('.backup.json'))
    .sort()
    .reverse()
    .map((name) => path.join(directory, name));
};

const writeBackup = (
  storePath: string,
  data: StoreData,
  version: number,
  now: number,
) => {
  const stamp = new Date(now).toISOString().replace(/[:.]/gu, '-');
  const backupPath = path.join(
    path.dirname(storePath),
    `${backupPrefix(storePath)}${version}-${stamp}.backup.json`,
  );
  writeFileDurably(backupPath, `${JSON.stringify(data, null, '\t')}\n`);
  return backupPath;
};

const pruneBackups = (storePath: string) => {
  for (const stale of listStoreBackups(storePath).slice(BACKUP_LIMIT)) {
    rmSync(stale, { force: true });
  }
};

/**
 * Runs the migrations newer than the saved state's version. Leaves state
 * written by a newer KindNode untouched.
 */
export const runStoreMigrations = (
  store: MigratableStore,
  migrations: StoreMigration[],
  context: MigrationContext = { now: Date.now() },
): StoreMigrationResult => {
  const original = store.store;
  const from = getStoreSchemaVersion(original);
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  const latest = ordered.at(-1)?.version ?? LEGACY_STORE_SCHEMA;
  if (from > latest) return { status: 'newer', version: from };
  const pending = ordered.filter(({ version }) => version > from);
  if (pending.length === 0) return { status: 'current', version: from };

  let next: StoreData;
  try {
    next = structuredClone(original);
    for (const migration of pending) {
      next = migration.migrate(next, context);
      migration.validate(next);
      next[STORE_SCHEMA_KEY] = migration.version;
    }
  } catch (error) {
    return { status: 'failed', from, error: asError(error) };
  }

  let backupPath: string;
  try {
    backupPath = writeBackup(store.path, original, from, context.now);
  } catch (error) {
    return { status: 'failed', from, error: asError(error) };
  }

  try {
    store.store = next;
    if (JSON.stringify(store.store) !== JSON.stringify(next)) {
      throw new Error('The migrated state did not save as written.');
    }
  } catch (error) {
    try {
      store.store = original;
    } catch {
      // The backup still has the previous state.
    }
    return { status: 'failed', from, error: asError(error) };
  }

  try {
    pruneBackups(store.path);
  } catch {
    // Old backups only take space.
  }
  return { status: 'migrated', from, to: latest, backupPath };
};

/** Replaces the saved state with a backup written by a migration. */
export const restoreStoreBackup = (
  store: MigratableStore,
  backupPath: string,
) => {
  const backup: unknown = JSON.parse(readFileSync(backupPath, 'utf8'));
  if (!isRecord(backup)) throw new Error('The backup is not saved app state.');
  store.store = backup;
};

const asError = (error: unknown) =>
  error instanceof Error ? error : new Error(String(error));

/**
 * Version 2: a node package lists its clients by ID instead of embedding a
 * copy of each client's record, so the user's nodes are the only source of a
 * client's current state. The `node.id` shape is what older versions read.
 *
 * A copy whose client record is missing is the only record of that client's
 * storage folder, so its folder is kept as retained storage, which KindNode
 * never deletes or lets another node overlap.
 */
export const packageClientsById: StoreMigration = {
  version: 2,
  description: 'Node packages list their clients by ID',
  migrate: (data, { now }) => {
    const packages = data.userNodePackages;
    if (!isRecord(packages) || !isRecord(packages.nodes)) return data;
    const nodes = isRecord(data.userNodes) ? data.userNodes.nodes : undefined;
    const records = isRecord(nodes) ? nodes : {};
    const retained: RetainedStorage[] = Array.isArray(
      data[RETAINED_STORAGE_KEY],
    )
      ? [...(data[RETAINED_STORAGE_KEY] as RetainedStorage[])]
      : [];

    for (const [packageId, value] of Object.entries(packages.nodes)) {
      if (!isRecord(value)) continue;
      // `nodes` was only ever set on in-memory copies. Never keep a copy.
      const { nodes: _copies, ...nodePackage } = value;
      packages.nodes[packageId] = nodePackage;
      if (!Array.isArray(nodePackage.services)) continue;
      nodePackage.services = nodePackage.services.map((service: unknown) => {
        if (!isRecord(service) || !isRecord(service.node)) return service;
        const { id, runtime } = service.node;
        if (typeof id !== 'string') return service;
        const dataDir = isRecord(runtime) ? runtime.dataDir : undefined;
        if (
          !records[id] &&
          typeof dataDir === 'string' &&
          dataDir &&
          !retained.some((entry) => entry.dataDir === dataDir)
        ) {
          retained.push({
            id,
            dataDir,
            recordedAtMs: now,
            reason: `The ${service.serviceName ?? service.serviceId} record of package ${packageId} was missing.`,
          });
        }
        return { ...service, node: { id } };
      });
    }
    if (retained.length) data[RETAINED_STORAGE_KEY] = retained;
    return data;
  },
  validate: (data) => {
    const packages = data.userNodePackages;
    if (packages === undefined) return;
    if (!isRecord(packages) || !isRecord(packages.nodes))
      throw new Error('The saved node packages are unreadable.');
    for (const [packageId, nodePackage] of Object.entries(packages.nodes)) {
      if (!isRecord(nodePackage) || !Array.isArray(nodePackage.services))
        throw new Error(`Node package ${packageId} has no client list.`);
      for (const service of nodePackage.services) {
        if (
          !isRecord(service) ||
          typeof service.serviceId !== 'string' ||
          !isRecord(service.node) ||
          typeof service.node.id !== 'string' ||
          Object.keys(service.node).length !== 1
        ) {
          throw new Error(
            `Node package ${packageId} has a client without a valid ID.`,
          );
        }
      }
    }
  },
};

/** Every migration, in version order. */
export const STORE_MIGRATIONS: StoreMigration[] = [packageClientsById];
