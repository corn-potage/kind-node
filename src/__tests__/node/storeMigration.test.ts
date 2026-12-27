import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Store from 'electron-store';
import { describe, expect } from 'vitest';
import { lookupIn, resolveServices } from '../../common/nodeSelectors';
import {
  type MigratableStore,
  RETAINED_STORAGE_KEY,
  STORE_MIGRATIONS,
  STORE_SCHEMA_KEY,
  type StoreData,
  type StoreMigration,
  listStoreBackups,
  restoreStoreBackup,
  runStoreMigrations,
} from '../../main/state/storeMigrations';
import { test } from './fixtures/backend';

const now = Date.parse('2026-12-27T10:00:00Z');

const legacyNode = (id: string, dataDir: string) => ({
  id,
  spec: { specId: id.split('-')[0], version: '1.0.0' },
  config: { configValuesMap: {} },
  runtime: {
    dataDir,
    usage: {
      diskGBs: [] as unknown[],
      memoryBytes: [] as unknown[],
      cpuPercent: [] as unknown[],
      syncedBlock: 0,
    },
  },
  status: 'stopped',
  createdTimestampMs: 1,
});

// A saved state from before migrations: each package embeds a copy of its
// clients, and one copy has no record of its own.
const legacyState = (root: string) => {
  const geth = legacyNode('geth-1', join(root, 'geth-1'));
  const teku = legacyNode('teku-1', join(root, 'teku-1'));
  const lost = legacyNode('teku-2', join(root, 'teku-2'));
  return {
    settings: { appLanguage: 'en' },
    userNodes: {
      nodes: {
        'geth-1': { ...geth, status: 'running' },
        'teku-1': teku,
        'geth-2': legacyNode('geth-2', join(root, 'geth-2')),
      },
      nodeIds: ['geth-1', 'teku-1', 'geth-2'],
    },
    userNodePackages: {
      nodes: {
        'pkg-1': {
          id: 'pkg-1',
          runtime: { dataDir: join(root, 'pkg-1') },
          services: [
            { serviceId: 'executionClient', serviceName: 'Geth', node: geth },
            { serviceId: 'consensusClient', serviceName: 'Teku', node: teku },
          ],
        },
        'pkg-2': {
          id: 'pkg-2',
          runtime: { dataDir: join(root, 'pkg-2') },
          services: [
            {
              serviceId: 'executionClient',
              serviceName: 'Geth',
              node: legacyNode('geth-2', join(root, 'geth-2')),
            },
            { serviceId: 'consensusClient', serviceName: 'Teku', node: lost },
          ],
        },
      },
      nodeIds: ['pkg-1', 'pkg-2'],
    },
  };
};

const openStore = (cwd: string) => new Store<StoreData>({ cwd });

describe('saved state migration', () => {
  test('lists package clients by ID and backs up the previous state', async ({
    storage,
  }) => {
    const legacy = legacyState(storage.selectedStorage);
    await storage.writeConfig(legacy);
    const store = openStore(storage.userData);

    const result = runStoreMigrations(store, STORE_MIGRATIONS, { now });

    expect(result).toMatchObject({ status: 'migrated', from: 1, to: 3 });
    const migrated = store.store as ReturnType<typeof legacyState>;
    expect(migrated[STORE_SCHEMA_KEY as never]).toBe(3);
    expect(migrated.userNodePackages.nodes['pkg-1'].services).toEqual([
      {
        serviceId: 'executionClient',
        serviceName: 'Geth',
        node: { id: 'geth-1' },
      },
      {
        serviceId: 'consensusClient',
        serviceName: 'Teku',
        node: { id: 'teku-1' },
      },
    ]);
    // Everything else is kept as it was.
    expect(migrated.userNodes).toEqual(legacy.userNodes);
    expect(migrated.settings).toEqual(legacy.settings);

    // Current client state now comes only from the user's nodes.
    const [execution] = resolveServices(
      migrated.userNodePackages.nodes['pkg-1'] as never,
      lookupIn(migrated.userNodes.nodes as never),
    );
    expect(execution.record?.status).toBe('running');

    // The backup is the file as it was before the migration.
    if (result.status !== 'migrated') throw new Error('Expected a migration');
    expect(JSON.parse(readFileSync(result.backupPath, 'utf8'))).toEqual(legacy);
  });

  test('keeps the storage of a client whose record was missing', async ({
    storage,
  }) => {
    await storage.writeConfig(legacyState(storage.selectedStorage));
    const store = openStore(storage.userData);

    runStoreMigrations(store, STORE_MIGRATIONS, { now });

    expect(store.get(RETAINED_STORAGE_KEY)).toEqual([
      {
        id: 'teku-2',
        dataDir: join(storage.selectedStorage, 'teku-2'),
        recordedAtMs: now,
        reason: 'The Teku record of package pkg-2 was missing.',
      },
    ]);
  });

  test('runs once', async ({ storage }) => {
    await storage.writeConfig(legacyState(storage.selectedStorage));
    const store = openStore(storage.userData);
    runStoreMigrations(store, STORE_MIGRATIONS, { now });
    const migrated = store.store;

    expect(
      runStoreMigrations(openStore(storage.userData), STORE_MIGRATIONS, {
        now: now + 1000,
      }),
    ).toEqual({ status: 'current', version: 3 });
    expect(openStore(storage.userData).store).toEqual(migrated);
    expect(listStoreBackups(store.path)).toHaveLength(1);
  });

  test('starts a new install at the current version', async ({ storage }) => {
    const store = openStore(storage.userData);
    expect(runStoreMigrations(store, STORE_MIGRATIONS, { now })).toMatchObject({
      status: 'migrated',
      to: 3,
    });
    expect(store.get(STORE_SCHEMA_KEY)).toBe(3);
  });

  test('leaves state from a newer KindNode untouched', async ({ storage }) => {
    const newer = { [STORE_SCHEMA_KEY]: 99, userNodePackages: { future: 1 } };
    await storage.writeConfig(newer);
    const store = openStore(storage.userData);

    expect(runStoreMigrations(store, STORE_MIGRATIONS, { now })).toEqual({
      status: 'newer',
      version: 99,
    });
    expect(store.store).toEqual(newer);
    expect(listStoreBackups(store.path)).toEqual([]);
  });

  test('a failed migration saves nothing', async ({ storage }) => {
    const legacy = legacyState(storage.selectedStorage);
    await storage.writeConfig(legacy);
    const store = openStore(storage.userData);
    const breaking: StoreMigration = {
      version: 4,
      description: 'fails validation after the earlier migrations ran',
      migrate: (data) => ({ ...data, userNodes: 'broken' }),
      validate: (data) => {
        if (typeof data.userNodes !== 'object') throw new Error('Unreadable');
      },
    };

    const result = runStoreMigrations(store, [...STORE_MIGRATIONS, breaking], {
      now,
    });

    expect(result).toMatchObject({ status: 'failed', from: 1 });
    expect(openStore(storage.userData).store).toEqual(legacy);
    expect(listStoreBackups(store.path)).toEqual([]);
  });

  test('restores the previous state when saving the migration fails', ({
    storage,
  }) => {
    const original = {
      userNodePackages: { nodes: {}, nodeIds: [] as string[] },
    };
    const writes: StoreData[] = [];
    let saved: StoreData = structuredClone(original);
    const store: MigratableStore = {
      path: join(storage.userData, 'config.json'),
      get store() {
        return structuredClone(saved);
      },
      set store(value) {
        writes.push(value);
        // The first write is the migration, which the disk rejects.
        if (writes.length === 1) throw new Error('ENOSPC');
        saved = structuredClone(value);
      },
    };

    expect(runStoreMigrations(store, STORE_MIGRATIONS, { now })).toMatchObject({
      status: 'failed',
      error: new Error('ENOSPC'),
    });
    expect(saved).toEqual(original);
    const [backup] = listStoreBackups(store.path);
    expect(JSON.parse(readFileSync(backup, 'utf8'))).toEqual(original);
  });

  test('a backup restores the state before the migration', async ({
    storage,
  }) => {
    const legacy = legacyState(storage.selectedStorage);
    await storage.writeConfig(legacy);
    const store = openStore(storage.userData);
    const result = runStoreMigrations(store, STORE_MIGRATIONS, { now });
    if (result.status !== 'migrated') throw new Error('Expected a migration');

    restoreStoreBackup(store, result.backupPath);

    expect(openStore(storage.userData).store).toEqual(legacy);
  });

  test('an older KindNode still finds each client of a migrated package', async ({
    storage,
  }) => {
    await storage.writeConfig(legacyState(storage.selectedStorage));
    const store = openStore(storage.userData);
    runStoreMigrations(store, STORE_MIGRATIONS, { now });
    const { userNodes, userNodePackages } = store.store as ReturnType<
      typeof legacyState
    >;

    // Older versions look clients up by `service.node.id`.
    const pkg = userNodePackages.nodes['pkg-1'];
    expect(
      pkg.services.map(
        (service) =>
          userNodes.nodes[service.node.id as keyof typeof userNodes.nodes]?.id,
      ),
    ).toEqual(['geth-1', 'teku-1']);
  });

  test('keeps the newest three backups', async ({ storage }) => {
    const store = openStore(storage.userData);
    for (let run = 0; run < 5; run++) {
      store.store = {
        userNodePackages: { nodes: {}, nodeIds: [] as string[] },
      };
      runStoreMigrations(store, STORE_MIGRATIONS, { now: now + run * 1000 });
    }
    const backups = listStoreBackups(store.path);
    expect(backups).toHaveLength(3);
    expect(backups[0]).toContain('2026-12-27T10-00-04');
  });

  test('moves saved resource samples out of node records', async ({
    storage,
  }) => {
    const legacy = legacyState(storage.selectedStorage);
    legacy.userNodes.nodes['geth-1'].runtime.usage = {
      cpuPercent: [
        { x: now - 1000, y: 12.5 },
        { x: now - 2000, y: Number.NaN },
      ],
      memoryBytes: [{ x: now - 1000, y: 40 }],
      diskGBs: [
        { x: now - 1000, y: 120 },
        { x: now - 2000, y: 119 },
      ],
      syncedBlock: 21_000_000,
    };
    await storage.writeConfig(legacy);
    const store = openStore(storage.userData);
    const imported = new Map<string, unknown>();

    runStoreMigrations(store, STORE_MIGRATIONS, {
      now,
      importResourceHistory: (id, samples) => imported.set(id, samples),
    });

    expect(imported).toEqual(
      new Map([
        [
          'geth-1',
          [
            { at: now - 1000, cpu: 12.5, memory: 40, disk: 120 },
            { at: now - 2000, disk: 119 },
          ],
        ],
      ]),
    );
    const { userNodes } = store.store as ReturnType<typeof legacyState>;
    expect(userNodes.nodes['geth-1'].runtime.usage).toEqual({
      diskGBs: [],
      memoryBytes: [],
      cpuPercent: [],
      syncedBlock: 0,
    });
  });

  test('a failed history import still empties the saved samples', async ({
    storage,
  }) => {
    const legacy = legacyState(storage.selectedStorage);
    legacy.userNodes.nodes['teku-1'].runtime.usage.diskGBs = [
      { x: now - 1000, y: 10 },
    ];
    await storage.writeConfig(legacy);
    const store = openStore(storage.userData);

    expect(
      runStoreMigrations(store, STORE_MIGRATIONS, {
        now,
        importResourceHistory: () => {
          throw new Error('ENOSPC');
        },
      }),
    ).toMatchObject({ status: 'migrated' });
    const { userNodes } = store.store as ReturnType<typeof legacyState>;
    expect(userNodes.nodes['teku-1'].runtime.usage.diskGBs).toEqual([]);
  });
});
