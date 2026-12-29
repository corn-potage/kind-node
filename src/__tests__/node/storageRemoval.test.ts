import { randomUUID } from 'node:crypto';
import { readFile, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { beforeEach, expect, vi } from 'vitest';
import type Node from '../../common/node';
import {
  type NodePackage,
  NodeStatus,
  getContainerName,
} from '../../common/node';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../../common/nodeSpec';
import { assertStorageUnused } from '../../main/containers/containerOwnership';
import { startNodeContainer as startPodmanNode } from '../../main/containers/nodeContainers';
import { setContainerRuntime } from '../../main/containers/runtime';
import { createNodeStorage } from '../../main/files';
import { removeNode, startNode } from '../../main/nodeManager';
import {
  getBulkRemovalPlan,
  removeAllNodePackages,
  removeNodePackage,
} from '../../main/nodePackageManager';
import { recoverNodeOperations } from '../../main/operationRecovery';
import { podmanRuntime } from '../../main/podman/podmanRuntime';
import {
  type JournalEntry,
  finishJournalEntry,
  getJournalEntries,
  journalResourceFor,
  saveJournalEntry,
} from '../../main/state/operationJournal';
import store from '../../main/state/store';
import { test } from './fixtures/backend';

const { nodes, packages, runPodman } = vi.hoisted(() => ({
  nodes: new Map<string, Node>(),
  packages: new Map<string, NodePackage>(),
  runPodman: vi.fn<(argumentsList: string[]) => Promise<string>>(),
}));

vi.mock('../../main/podman/podman-desktop/podman-cli', () => ({
  execPromise: (_cli: string, args: string[]) => runPodman(args),
  getPodmanCli: () => 'podman',
  getInstallationPath: () => '',
}));
vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/state/store', async () =>
  (await import('../fixtures/memoryStore')).memoryStoreModule(),
);
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/node/setLastRunningTime', () => ({
  setLastRunningTime: vi.fn(),
}));
vi.mock('../../main/nodeLibraryManager', () => ({}));
vi.mock('../../main/containers/nodeContainers', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../main/containers/nodeContainers')
  >()),
  startNodeContainer: vi.fn(),
  removePackageNetwork: vi.fn(async () => {}),
}));
vi.mock('../../main/ports', () => ({ checkNodePortsAndNotify: vi.fn() }));
vi.mock('../../main/state/nodeLibrary', () => ({}));
vi.mock('../../main/state/notifications', () => ({ addNotification: vi.fn() }));
vi.mock('../../main/state/nodes', () => ({
  getNode: (id: string) => nodes.get(id),
  getNodes: () => [...nodes.values()],
  updateNode: (node: Node) => nodes.set(node.id, node),
  removeNode: (id: string) => {
    const node = nodes.get(id);
    nodes.delete(id);
    return node;
  },
  getSetPortHasChanged: () => false,
}));
vi.mock('../../main/state/nodePackages', () => ({
  getNodePackage: (id: string) => packages.get(id),
  getNodePackages: () => [...packages.values()],
  updateNodePackage: (nodePackage: NodePackage) =>
    packages.set(nodePackage.id, nodePackage),
  removeNodePackage: (id: string) => {
    const nodePackage = packages.get(id);
    packages.delete(id);
    return nodePackage;
  },
}));

setContainerRuntime(podmanRuntime);

const createServiceFixture = async (
  parentPath: string,
  specId: string,
  containerId: string,
): Promise<Node> => {
  const id = randomUUID();
  const storage = await createNodeStorage(id, parentPath);
  const node: Node = {
    id,
    spec: {
      specId,
      displayName: specId,
      execution: { defaultExecutionType: 'docker' },
    } as NodeSpecification,
    status: NodeStatus.running,
    config: { configValuesMap: {} },
    runtime: {
      ...storage,
      usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
      processIds: [containerId],
    },
    createdTimestampMs: 10,
  };
  nodes.set(id, node);
  await writeFile(path.join(storage.dataDir, 'chain.db'), specId);
  return node;
};

const seedPodman = (services: Node[]) => {
  const containers = new Map(
    services.map((node) => [
      node.runtime.processIds[0],
      getContainerName(node),
    ]),
  );
  runPodman.mockImplementation(async (args) => {
    if (args[0] === 'ps') {
      return [...containers].map(([id, name]) => `${id} ${name}`).join('\n');
    }
    if (args[0] === 'stop') return '';
    if (args[0] === 'container' && args[1] === 'rm') {
      containers.delete(args[3]);
      return '';
    }
    throw new Error(`Unexpected Podman operation ${args.join(' ')}`);
  });
};

beforeEach(() => {
  for (const { id } of getJournalEntries()) finishJournalEntry(id);
  nodes.clear();
  packages.clear();
  vi.resetAllMocks();
});

test('an interrupted removal requires fresh approval before deleting chain data', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  seedPodman([node]);
  saveJournalEntry({
    kind: 'remove-node',
    id: node.id,
    resources: [journalResourceFor(node)],
    stage: 'removing-storage',
    deleteStorage: true,
  });

  await recoverNodeOperations(true);
  expect(getJournalEntries()).toHaveLength(1);
  expect(
    await readFile(path.join(node.runtime.dataDir, 'chain.db'), 'utf8'),
  ).toBe('geth');
  await expect(startNode(node.id)).rejects.toThrow('interrupted');
  expect(runPodman).not.toHaveBeenCalled();

  await removeNode(node.id, { isDeleteStorage: false });
  expect(getJournalEntries()).toEqual([]);
  expect(nodes.has(node.id)).toBe(false);
  expect((await stat(node.runtime.dataDir)).isDirectory()).toBe(true);
});

test('replays record removal after containers and data have already been removed', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  seedPodman([node]);
  const entry: JournalEntry = {
    kind: 'remove-node',
    id: node.id,
    resources: [journalResourceFor(node)],
    stage: 'removing-records',
    deleteStorage: true,
  };
  await removeNode(node.id, {
    isDeleteStorage: true,
    expectedStoragePaths: [node.runtime.dataDir],
  });
  nodes.set(node.id, node); // Restore the metadata a crash would have left.
  saveJournalEntry(entry);
  await recoverNodeOperations(true);
  await recoverNodeOperations(true);

  expect(nodes.has(node.id)).toBe(false);
  expect(getJournalEntries()).toEqual([]);
});

test('requires the original path confirmation and a successful Podman query', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  await expect(
    removeNode(node.id, {
      isDeleteStorage: true,
      expectedStoragePaths: [storage.selectedStorage],
    }),
  ).rejects.toThrow('storage paths changed');
  expect(runPodman).not.toHaveBeenCalled();

  runPodman.mockRejectedValue(new Error('Podman is disconnected'));
  const options = {
    isDeleteStorage: true,
    expectedStoragePaths: [node.runtime.dataDir],
  };
  await expect(removeNode(node.id, options)).rejects.toThrow(
    'Podman is disconnected',
  );
  expect(nodes.get(node.id)?.status).toBe(NodeStatus.errorStopping);
  expect(
    await readFile(path.join(node.runtime.dataDir, 'chain.db'), 'utf8'),
  ).toBe('geth');

  seedPodman([node]);
  await removeNode(node.id, options);
  expect(nodes.has(node.id)).toBe(false);
  await expect(stat(node.runtime.dataDir)).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

test('retains all package and service records and data when a required shutdown fails', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const ethereumId = randomUUID();
  const packageStorage = await createNodeStorage(
    ethereumId,
    storage.selectedStorage,
  );
  const execution = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  const consensus = await createServiceFixture(
    storage.selectedStorage,
    'teku',
    'b'.repeat(64),
  );
  const ethereum: NodePackage = {
    id: ethereumId,
    spec: { specId: 'ethereum' } as NodePackageSpecification,
    config: { configValuesMap: {} },
    status: NodeStatus.running,
    runtime: { ...execution.runtime, ...packageStorage },
    services: [
      {
        node: { id: execution.id },
        serviceId: 'executionClient',
        serviceName: 'Geth',
      },
      {
        node: { id: consensus.id },
        serviceId: 'consensusClient',
        serviceName: 'Teku',
      },
    ],
    createdTimestampMs: 1,
  };
  packages.set(ethereumId, ethereum);
  seedPodman([execution, consensus]);
  const command = runPodman.getMockImplementation();
  runPodman.mockImplementation(async (args) => {
    if (args[0] === 'stop' && args.at(-1) === consensus.runtime.processIds[0]) {
      throw new Error('Failed to stop consensus');
    }
    return command(args);
  });

  const [{ storagePaths }] = await getBulkRemovalPlan();
  expect(storagePaths).toContain(execution.runtime.dataDir);
  expect(storagePaths).toContain(consensus.runtime.dataDir);
  const options = { isDeleteStorage: true, expectedStoragePaths: storagePaths };
  await expect(removeNodePackage(ethereumId, options)).rejects.toThrow(
    'Failed to stop consensus',
  );
  expect(packages.get(ethereumId)?.status).toBe(NodeStatus.errorStopping);
  expect(nodes.size).toBe(2);
  for (const dataDir of storagePaths) {
    expect((await stat(dataDir)).isDirectory()).toBe(true);
  }

  // A retry sees the execution container is already absent. A failed remove
  // of the remaining container still protects all data and records.
  runPodman.mockImplementation(async (args) => {
    if (args[0] === 'container' && args[1] === 'rm') {
      throw new Error('Podman could not remove the container');
    }
    return command(args);
  });
  await expect(removeNodePackage(ethereumId, options)).rejects.toThrow(
    'could not remove the container',
  );
  expect(packages.has(ethereumId)).toBe(true);
  expect(nodes.size).toBe(2);

  runPodman.mockImplementation(command);
  await removeNodePackage(ethereumId, options);
  expect(packages.has(ethereumId)).toBe(false);
  expect(nodes.size).toBe(0);
  for (const dataDir of storagePaths) {
    await expect(stat(dataDir)).rejects.toMatchObject({ code: 'ENOENT' });
  }
});

test('blocks storage deletion required by an unrelated Podman mount', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  runPodman.mockImplementation(async (args) => {
    if (args[0] === 'ps') return `${'b'.repeat(64)} other-service`;
    if (args[1] === 'inspect') {
      return JSON.stringify({
        State: { Running: true },
        Mounts: [{ Type: 'bind', Source: storage.selectedStorage }],
      });
    }
    throw new Error(`Unexpected Podman operation ${args.join(' ')}`);
  });
  await expect(
    removeNode(node.id, {
      isDeleteStorage: true,
      expectedStoragePaths: [node.runtime.dataDir],
    }),
  ).rejects.toThrow('other-service still mounts');
  expect(nodes.has(node.id)).toBe(true);
  expect(
    await readFile(path.join(node.runtime.dataDir, 'chain.db'), 'utf8'),
  ).toBe('geth');
});

test('retains the record when storage changes during shutdown', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  seedPodman([node]);
  const command = runPodman.getMockImplementation();
  runPodman.mockImplementation(async (args) => {
    if (args[0] === 'stop') {
      const other = await createServiceFixture(
        storage.selectedStorage,
        'other',
        'c'.repeat(64),
      );
      other.runtime.dataDir = node.runtime.dataDir;
    }
    return command(args);
  });
  await expect(
    removeNode(node.id, {
      isDeleteStorage: true,
      expectedStoragePaths: [node.runtime.dataDir],
    }),
  ).rejects.toThrow('Could not delete storage');
  expect(nodes.has(node.id)).toBe(true);
  expect(
    await readFile(path.join(node.runtime.dataDir, 'chain.db'), 'utf8'),
  ).toBe('geth');
});

test('waits for a pending start before removing a node and its data', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  node.status = NodeStatus.stopped;
  let finishStart: (containerIds: string[]) => void = () => {};
  vi.mocked(startPodmanNode).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishStart = resolve;
      }),
  );
  const start = startNode(node.id);
  seedPodman([node]);
  const removal = removeNode(node.id, {
    isDeleteStorage: true,
    expectedStoragePaths: [node.runtime.dataDir],
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(runPodman).not.toHaveBeenCalled();
  expect(nodes.get(node.id)?.status).toBe(NodeStatus.starting);
  expect((await stat(node.runtime.dataDir)).isDirectory()).toBe(true);

  finishStart(node.runtime.processIds);
  await start;
  await removal;
  expect(nodes.has(node.id)).toBe(false);
  await expect(stat(node.runtime.dataDir)).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

test('never stops a renamed container and a different container using its old name', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const id = 'a'.repeat(64);
  const node = await createServiceFixture(storage.selectedStorage, 'geth', id);
  runPodman.mockResolvedValue(
    [`${id} renamed`, `${'b'.repeat(64)} ${getContainerName(node)}`].join('\n'),
  );
  await expect(
    removeNode(node.id, {
      isDeleteStorage: true,
      expectedStoragePaths: [node.runtime.dataDir],
    }),
  ).rejects.toThrow('refers to a different container');
  expect(runPodman.mock.calls.map(([args]) => args[0])).toEqual(['ps']);
  expect(nodes.has(node.id)).toBe(true);
});

test('requires matching storage before removing a container by name alone', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  node.runtime.processIds = undefined;
  runPodman
    .mockResolvedValueOnce(`${'b'.repeat(64)} ${getContainerName(node)}`)
    .mockResolvedValueOnce(
      JSON.stringify({
        State: { Running: true },
        Mounts: [{ Type: 'bind', Source: storage.userData }],
      }),
    );
  await expect(removeNode(node.id, { isDeleteStorage: false })).rejects.toThrow(
    'Could not establish ownership',
  );
  expect(runPodman.mock.calls.map(([args]) => args[1])).toEqual([
    '--all',
    'inspect',
  ]);
  expect(nodes.has(node.id)).toBe(true);
});

test('refuses to remove a package service still referenced by another package', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  const firstId = randomUUID();
  const secondId = randomUUID();
  const firstStorage = await createNodeStorage(
    firstId,
    storage.selectedStorage,
  );
  const secondStorage = await createNodeStorage(
    secondId,
    storage.selectedStorage,
  );
  const first: NodePackage = {
    id: firstId,
    spec: { specId: 'ethereum' } as NodePackageSpecification,
    config: { configValuesMap: {} },
    status: NodeStatus.running,
    runtime: { ...node.runtime, ...firstStorage },
    services: [
      {
        node: { id: node.id },
        serviceId: 'executionClient',
        serviceName: 'Geth',
      },
    ],
    createdTimestampMs: 1,
  };
  packages.set(firstId, first);
  const confirmedPlan = await getBulkRemovalPlan();
  packages.set(secondId, {
    ...first,
    id: secondId,
    runtime: { ...node.runtime, ...secondStorage },
  });
  await expect(removeAllNodePackages(confirmedPlan)).rejects.toThrow(
    'installed nodes changed',
  );
  for (const isDeleteStorage of [false, true]) {
    await expect(
      removeNodePackage(firstId, { isDeleteStorage }),
    ).rejects.toThrow('Another node package references');
  }
  expect(runPodman).not.toHaveBeenCalled();
  expect(packages.size).toBe(2);
  expect(nodes.has(node.id)).toBe(true);
});

test('refuses to replace Reth with testnet data outside its bind mount', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const id = 'a'.repeat(64);
  const node = await createServiceFixture(storage.selectedStorage, 'reth', id);
  const target = '/root/.local/share/reth/mainnet';
  const cmd = ['node', '--chain', 'hoodi'];
  let source = node.runtime.dataDir;
  let present = true;
  runPodman.mockImplementation(async (args) => {
    if (args[0] === 'ps')
      return present ? `${id} ${getContainerName(node)}` : '';
    if (args[1] === 'inspect')
      return JSON.stringify({
        State: { Running: true },
        Config: { Cmd: cmd },
        Mounts: [{ Type: 'bind', Source: source, Destination: target }],
      });
    if (args[1] === 'rm') present = false;
    return '';
  });
  const { removeNodeContainers: removePodmanNodeForStorage } = await import(
    '../../main/containers/containerOwnership'
  );
  await expect(removePodmanNodeForStorage(node)).rejects.toThrow('back up');
  expect(runPodman.mock.calls.map(([args]) => args[0])).toEqual([
    'ps',
    'container',
  ]);
  cmd.length = 0;
  await expect(removePodmanNodeForStorage(node)).rejects.toThrow('verify');
  cmd.push('node', '--chain=sepolia');
  await expect(removePodmanNodeForStorage(node)).rejects.toThrow('back up');
  cmd.push('--datadir', target);
  source = storage.userData;
  await expect(removePodmanNodeForStorage(node)).rejects.toThrow('back up');
  expect(present).toBe(true);
  source = node.runtime.dataDir;
  await removePodmanNodeForStorage(node);
  expect(present).toBe(false);
});

test('keeps the data of a package whose client record is missing', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const ethereumId = randomUUID();
  const packageStorage = await createNodeStorage(
    ethereumId,
    storage.selectedStorage,
  );
  const execution = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  execution.status = NodeStatus.stopped;
  packages.set(ethereumId, {
    id: ethereumId,
    spec: { specId: 'ethereum' } as NodePackageSpecification,
    config: { configValuesMap: {} },
    status: NodeStatus.stopped,
    runtime: { ...execution.runtime, ...packageStorage },
    services: [
      {
        node: { id: execution.id },
        serviceId: 'executionClient',
        serviceName: 'Geth',
      },
      {
        node: { id: randomUUID() },
        serviceId: 'consensusClient',
        serviceName: 'Teku',
      },
    ],
    createdTimestampMs: 1,
  });
  seedPodman([]);

  await expect(getBulkRemovalPlan()).rejects.toThrow(
    'A client record of this node is missing',
  );
  await expect(
    removeNodePackage(ethereumId, {
      isDeleteStorage: true,
      expectedStoragePaths: [packageStorage.dataDir, execution.runtime.dataDir],
    }),
  ).rejects.toThrow('Keep Node Data');
  expect(packages.has(ethereumId)).toBe(true);

  await removeNodePackage(ethereumId, { isDeleteStorage: false });
  expect(packages.has(ethereumId)).toBe(false);
  expect(nodes.size).toBe(0);
  expect((await stat(execution.runtime.dataDir)).isDirectory()).toBe(true);
});

test('never deletes storage that overlaps retained storage', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  node.status = NodeStatus.stopped;
  seedPodman([]);
  // The folder of a client whose record was lost, inside this node's data.
  store.set('retainedStorageV1', [
    {
      id: 'lost-client',
      dataDir: path.join(node.runtime.dataDir, 'lost-client'),
      recordedAtMs: 1,
      reason: 'test',
    },
  ]);
  try {
    await expect(
      removeNode(node.id, {
        isDeleteStorage: true,
        expectedStoragePaths: [node.runtime.dataDir],
      }),
    ).rejects.toThrow('Another node shares storage');
    expect((await stat(node.runtime.dataDir)).isDirectory()).toBe(true);
  } finally {
    store.set('retainedStorageV1', []);
  }
});

test('bulk removal includes standalone nodes and rejects changed plans', async ({
  storage,
}) => {
  vi.mocked(app.getPath).mockReturnValue(storage.userData);
  const node = await createServiceFixture(
    storage.selectedStorage,
    'geth',
    'a'.repeat(64),
  );
  seedPodman([node]);
  await expect(removeAllNodePackages([])).rejects.toThrow(
    'installed nodes changed',
  );
  expect(runPodman).not.toHaveBeenCalled();
  const plan = await getBulkRemovalPlan();
  expect(plan).toEqual([
    { nodeId: node.id, storagePaths: [node.runtime.dataDir] },
  ]);
  await removeAllNodePackages(plan);
  expect(runPodman).toHaveBeenCalledWith([
    'stop',
    '--time',
    '120',
    '--ignore',
    'a'.repeat(64),
  ]);
  expect(nodes.size).toBe(0);
});
test('storage aliases cannot hide a bind mount', async ({ storage }) => {
  const alias = path.join(storage.userData, 'alias');
  await symlink(storage.selectedStorage, alias, 'dir');
  runPodman
    .mockResolvedValueOnce(`${'b'.repeat(64)} other`)
    .mockResolvedValueOnce(
      JSON.stringify({
        State: { Running: true },
        Mounts: [{ Type: 'bind', Source: storage.selectedStorage }],
      }),
    );
  await expect(assertStorageUnused([alias])).rejects.toThrow('still mounts');
});
