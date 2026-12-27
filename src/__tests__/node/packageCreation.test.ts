import { randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { beforeEach, expect, vi } from 'vitest';
import ethereum from '../../common/NodeSpecs/ethereum/ethereum-v1.0.0.json';
import geth from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import lighthouse from '../../common/NodeSpecs/lighthouse/lighthouse-v1.0.0.json';
import type Node from '../../common/node';
import type { NodePackage } from '../../common/node';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../../common/nodeSpec';
import { assertStorageUnused as assertPodmanStorageUnused } from '../../main/containers/containerOwnership';
import { createNodeStorage } from '../../main/files';
import {
  addNodePackage,
  startNodePackage,
} from '../../main/nodePackageManager';
import { recoverNodeOperations } from '../../main/operationRecovery';
import * as nodeStore from '../../main/state/nodes';
import {
  finishJournalEntry,
  getJournalEntries,
  journalResourceFor,
  saveJournalEntry,
} from '../../main/state/operationJournal';
import { createJwtSecretAtDirs } from '../../main/util/jwtSecrets';
import { test } from './fixtures/backend';

const { nodes, packages } = vi.hoisted(() => ({
  nodes: new Map<string, Node>(),
  packages: new Map<string, NodePackage>(),
}));

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/state/store', () => {
  const values = new Map<string, unknown>();
  return {
    default: {
      get: (key: string) => structuredClone(values.get(key)),
      set: (key: string, value: unknown) =>
        values.set(key, structuredClone(value)),
    },
  };
});
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/node/setLastRunningTime', () => ({
  setLastRunningTime: vi.fn(),
}));
vi.mock('../../main/nodeLibraryManager', () => ({}));
vi.mock('../../main/containers/nodeContainers', () => ({}));
vi.mock('../../main/containers/containerMonitoring', () => ({}));
vi.mock('../../main/containers/containerOwnership', () => ({
  assertStorageUnused: vi.fn(),
}));
vi.mock('../../main/ports', () => ({ checkNodePortsAndNotify: vi.fn() }));
vi.mock('../../main/state/nodeLibrary', () => ({}));
vi.mock('../../main/state/notifications', () => ({ addNotification: vi.fn() }));
vi.mock('../../main/util/jwtSecrets', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createJwtSecretAtDirs: vi.fn(),
}));
vi.mock('../../main/state/nodes', () => ({
  getNode: (id: string) => nodes.get(id),
  getNodes: () => [...nodes.values()],
  getNodeBySpecId: (): Node | undefined => undefined,
  addNode: vi.fn((node: Node) => {
    nodes.set(node.id, node);
    return node;
  }),
  updateNode: (node: Node) => nodes.set(node.id, node),
  removeNode: (id: string) => {
    const node = nodes.get(id);
    nodes.delete(id);
    return node;
  },
}));
vi.mock('../../main/state/nodePackages', () => ({
  getNodePackage: (id: string) => packages.get(id),
  getNodePackages: () => [...packages.values()],
  addNodePackage: (nodePackage: NodePackage) =>
    packages.set(nodePackage.id, nodePackage),
  updateNodePackage: (nodePackage: NodePackage) =>
    packages.set(nodePackage.id, nodePackage),
  removeNodePackage: (id: string) => {
    const nodePackage = packages.get(id);
    packages.delete(id);
    return nodePackage;
  },
}));

const packageSpec = ethereum as NodePackageSpecification;
const services = [
  {
    serviceId: 'executionClient',
    serviceName: 'Execution Client',
    spec: geth as NodeSpecification,
  },
  {
    serviceId: 'consensusClient',
    serviceName: 'Consensus Client',
    spec: lighthouse as NodeSpecification,
  },
];

beforeEach(async () => {
  for (const { id } of getJournalEntries()) finishJournalEntry(id);
  nodes.clear();
  packages.clear();
  vi.mocked(createJwtSecretAtDirs).mockReset();
});

test('creates a package with its services and their storage', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const nodePackage = await addNodePackage(packageSpec, services, {
    storageLocation: storage.selectedStorage,
  });
  expect(packages.get(nodePackage.id)?.services).toHaveLength(2);
  expect(nodes.size).toBe(2);
  for (const record of [nodePackage, ...nodes.values()]) {
    expect((await stat(record.runtime.dataDir)).isDirectory()).toBe(true);
  }
});

test('removes only what a failed attempt created', async ({ storage }) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const unrelated = path.join(storage.selectedStorage, 'existing chain data');
  await mkdir(unrelated);
  await writeFile(path.join(unrelated, 'chain.db'), 'keep me');
  vi.mocked(createJwtSecretAtDirs).mockRejectedValue(new Error('disk full'));

  await expect(
    addNodePackage(packageSpec, services, {
      storageLocation: storage.selectedStorage,
    }),
  ).rejects.toThrow('disk full');
  expect(packages.size).toBe(0);
  expect(nodes.size).toBe(0);
  expect(await readdir(storage.selectedStorage)).toEqual([
    'existing chain data',
  ]);
  expect(await readdir(unrelated)).toEqual(['chain.db']);
});

test('rolls back the first service when a later one cannot be added', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  await expect(
    addNodePackage(
      packageSpec,
      [services[0], { ...services[1], serviceId: 'unknownService' }],
      { storageLocation: storage.selectedStorage },
    ),
  ).rejects.toThrow('has no service unknownService');
  expect(packages.size).toBe(0);
  expect(nodes.size).toBe(0);
  expect(await readdir(storage.selectedStorage)).toEqual([]);
});

test('rolls back service storage when saving the node fails', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const unrelated = path.join(storage.selectedStorage, 'existing chain data');
  await mkdir(unrelated);
  await writeFile(path.join(unrelated, 'chain.db'), 'keep me');
  vi.mocked(nodeStore.addNode).mockImplementationOnce((node) => {
    nodes.set(node.id, node);
    throw new Error('node store write failed');
  });

  await expect(
    addNodePackage(packageSpec, services, {
      storageLocation: storage.selectedStorage,
    }),
  ).rejects.toThrow('node store write failed');

  expect(packages.size).toBe(0);
  expect(nodes.size).toBe(0);
  expect(await readdir(storage.selectedStorage)).toEqual([
    'existing chain data',
  ]);
  expect(await readdir(unrelated)).toEqual(['chain.db']);
});

test('rolls back an unpublished package after a restart and can replay recovery', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const nodePackage = await addNodePackage(packageSpec, services, {
    storageLocation: storage.selectedStorage,
  });
  const unrelated = path.join(storage.selectedStorage, 'keep');
  await mkdir(unrelated);
  const entry = {
    kind: 'create-package',
    stage: 'publishing',
    id: nodePackage.id,
    resources: [nodePackage, ...nodes.values()].map(journalResourceFor),
  } as const;
  saveJournalEntry(entry);
  packages.delete(nodePackage.id); // The process died before the package write.

  await recoverNodeOperations(false);
  expect(nodes.size).toBe(2);
  expect(getJournalEntries()).toHaveLength(1);
  await recoverNodeOperations(true);
  expect(assertPodmanStorageUnused).toHaveBeenCalledWith(
    entry.resources.map(({ dataDir }) => dataDir),
  );
  expect(nodes.size).toBe(0);
  expect(await readdir(storage.selectedStorage)).toEqual(['keep']);

  saveJournalEntry(entry); // Simulate a crash just before clearing the entry.
  await recoverNodeOperations(true);
  expect(getJournalEntries()).toEqual([]);
  expect(await readdir(storage.selectedStorage)).toEqual(['keep']);
});

test('keeps a fully published package and clears its leftover journal entry', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const nodePackage = await addNodePackage(packageSpec, services, {
    storageLocation: storage.selectedStorage,
  });
  saveJournalEntry({
    kind: 'create-package',
    stage: 'publishing',
    id: nodePackage.id,
    resources: [nodePackage, ...nodes.values()].map(journalResourceFor),
  });
  await expect(startNodePackage(nodePackage.id)).rejects.toThrow('interrupted');
  await recoverNodeOperations(false);

  expect(getJournalEntries()).toEqual([]);
  expect(packages.has(nodePackage.id)).toBe(true);
  expect(nodes.size).toBe(2);
  expect((await stat(nodePackage.runtime.dataDir)).isDirectory()).toBe(true);
});

test('preserves storage if the process died before ownership was recorded', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const id = randomUUID();
  const { dataDir } = await createNodeStorage(id, storage.selectedStorage);
  saveJournalEntry({
    kind: 'create-package',
    stage: 'creating',
    id,
    resources: [{ id, dataDir }],
  });

  await recoverNodeOperations(true);

  expect(getJournalEntries()).toHaveLength(1);
  expect((await stat(dataDir)).isDirectory()).toBe(true);
});

test('rejects a mixed-network pair before allocating storage', async ({
  storage,
}) => {
  await expect(
    addNodePackage(
      packageSpec,
      [
        services[0],
        { ...services[1], initialConfigValues: { network: 'Hoodi' } },
      ],
      {
        storageLocation: storage.selectedStorage,
        configValues: { network: 'Mainnet' },
      },
    ),
  ).rejects.toThrow('must support and use Mainnet');
  expect(await readdir(storage.selectedStorage)).toEqual([]);
  expect(nodes.size).toBe(0);
});
