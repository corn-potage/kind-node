import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { beforeEach, expect, vi } from 'vitest';
import type Node from '../../common/node';
import type { NodePackage } from '../../common/node';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../../common/nodeSpec';
import { addNodePackage } from '../../main/nodePackageManager';
import * as nodeStore from '../../main/state/nodes';
import { createJwtSecretAtDirs } from '../../main/util/jwtSecrets';
import { test } from './fixtures/backend';

const { nodes, packages } = vi.hoisted(() => ({
  nodes: new Map<string, Node>(),
  packages: new Map<string, NodePackage>(),
}));

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/node/setLastRunningTime', () => ({
  setLastRunningTime: vi.fn(),
}));
vi.mock('../../main/nodeLibraryManager', () => ({}));
vi.mock('../../main/podman/podman', () => ({}));
vi.mock('../../main/podman/removal', () => ({}));
vi.mock('../../main/ports', () => ({ checkNodePortsAndNotify: vi.fn() }));
vi.mock('../../main/state/nodeLibrary', () => ({}));
vi.mock('../../main/state/notifications', () => ({}));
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

const packageSpec = {
  specId: 'ethereum',
  displayName: 'Ethereum',
  execution: {
    services: [
      {
        serviceId: 'executionClient',
        name: 'Execution Client',
        requiresCommonJwtSecret: true,
      },
      {
        serviceId: 'consensusClient',
        name: 'Consensus Client',
        requiresCommonJwtSecret: true,
      },
    ],
  },
} as unknown as NodePackageSpecification;

const clientSpec = (specId: string) =>
  ({
    specId,
    displayName: specId,
    execution: { defaultExecutionType: 'docker' },
  }) as NodeSpecification;

const services = [
  {
    serviceId: 'executionClient',
    serviceName: 'Execution Client',
    spec: clientSpec('geth'),
  },
  {
    serviceId: 'consensusClient',
    serviceName: 'Consensus Client',
    spec: clientSpec('lighthouse'),
  },
];

beforeEach(async () => {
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
