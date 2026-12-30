import { powerMonitor } from 'electron';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import erigonSpec from '../../common/NodeSpecs/erigon/erigon-v1.0.0.json';
import ethereum from '../../common/NodeSpecs/ethereum/ethereum-v1.0.0.json';
import geth from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import lighthouse from '../../common/NodeSpecs/lighthouse/lighthouse-v1.0.0.json';
import teku from '../../common/NodeSpecs/teku/teku-v1.0.0.json';
import type { ClientHealth, PackageHealth } from '../../common/health';
import type Node from '../../common/node';
import { type NodePackage, NodeStatus, NodeStoppedBy } from '../../common/node';
import { injectDefaultControllerConfig } from '../../common/node-spec-tool/injectDefaultControllerConfig';
import { buildCliArgs } from '../../common/nodeConfig';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../../common/nodeSpec';
import { createApplicationLifecycle } from '../../main/applicationLifecycle';
import { verifyUpgrade } from '../../main/clientVersionManager';
import { NOTIFICATIONS } from '../../main/consts/notifications';
import {
  catchUpContainerEvents,
  onContainerEvent,
} from '../../main/containerEvents';
import { startMonitoring } from '../../main/containers/containerMonitoring';
import {
  removeNodeContainers as removePodmanNodeForStorage,
  verifyContainerOwnership as verifyPodmanContainerOwnership,
} from '../../main/containers/containerOwnership';
import {
  NETWORK_POLICY_LABEL,
  NETWORK_POLICY_VERSION,
} from '../../main/containers/networkPolicy';
import {
  ensurePackageNetwork as ensurePrivateNetwork,
  getNodeNetwork as getNodePrivateNetwork,
  prepareNodeStart as preparePodmanStart,
  startNodeContainer as startPodmanNode,
  stopNodeContainer as stopPodmanNode,
} from '../../main/containers/nodeContainers';
import {
  type ContainerRuntime,
  setContainerRuntime,
} from '../../main/containers/runtime';
import { getRuntime } from '../../main/health/runtime';
import { reconcileAndRestartNodes } from '../../main/lifecycleStartup';
import { getCheckForControllerUpdate } from '../../main/nodeLibraryManager';
import {
  applyNodeUpdate,
  confirmDeferredUpdates,
  getNodeUpdateForDisplay,
  resetNodeConfig,
  startNode,
  stopNode,
  updateNodeSettings,
} from '../../main/nodeManager';
import { withNodeOperations } from '../../main/nodeOperations';
import {
  removeNodePackage,
  restoreMaintenanceClients,
  startNodePackage,
  stopAllNodePackages,
  stopClientsForShutdown,
  stopNodePackage,
} from '../../main/nodePackageManager';
import { deriveNodePackageStatus } from '../../main/nodePackageStatus';
import { initialize as initializePower } from '../../main/power';
import { addNotification } from '../../main/state/notifications';
import {
  finishJournalEntry,
  getJournalEntries,
  journalResourceFor,
  saveJournalEntry,
} from '../../main/state/operationJournal';
import store from '../../main/state/store';

// These lifecycle tests simulate starts without an RPC server. Live
// observation checks are exercised separately in the health tests.
vi.mock('../../main/clientVersionManager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../main/clientVersionManager')>()),
  verifyUpgrade: vi.fn(async () => {}),
}));
const { nodes, packages } = vi.hoisted(() => ({
  nodes: new Map<string, Node>(),
  packages: new Map<string, NodePackage>(),
}));

// electron-store hands out copies, so the mocks do too.
vi.mock('../../main/state/nodes', () => ({
  getNode: (id: string) => {
    const node = nodes.get(id);
    return node && structuredClone(node);
  },
  getNodes: () => [...nodes.values()].map((node) => structuredClone(node)),
  updateNode: (node: Node) => nodes.set(node.id, structuredClone(node)),
  removeNode: (id: string) => {
    const node = nodes.get(id);
    nodes.delete(id);
    return node;
  },
  getSetPortHasChanged: () => false,
  updateNodeProperties: (id: string, properties: Partial<Node>) => {
    nodes.set(
      id,
      structuredClone({ ...(nodes.get(id) as Node), ...properties }),
    );
    return structuredClone(nodes.get(id));
  },
}));
vi.mock('../../main/state/nodePackages', () => ({
  getNodePackage: (id: string) => {
    const nodePackage = packages.get(id);
    return nodePackage && structuredClone(nodePackage);
  },
  getNodePackages: () =>
    [...packages.values()].map((nodePackage) => structuredClone(nodePackage)),
  getNodePackageByServiceNodeId: (nodeId: string) => {
    const nodePackage = [...packages.values()].find(({ services }) =>
      services.some(({ node }) => node.id === nodeId),
    );
    return nodePackage && structuredClone(nodePackage);
  },
  updateNodePackage: (nodePackage: NodePackage) =>
    packages.set(nodePackage.id, structuredClone(nodePackage)),
  removeNodePackage: (id: string) => {
    const nodePackage = packages.get(id);
    packages.delete(id);
    return nodePackage;
  },
}));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    app: { getPath: vi.fn() },
    powerMonitor: Object.assign(new EventEmitter(), {
      isOnBatteryPower: () => false,
      onBatteryPower: false,
    }),
  };
});
vi.mock('../../main/history/recorder', () => ({ forgetHistory: vi.fn() }));
vi.mock('../../main/state/store', async () =>
  (await import('../fixtures/memoryStore')).memoryStoreModule(),
);
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/node/setLastRunningTime', () => ({
  setLastRunningTime: vi.fn(),
}));
vi.mock('../../main/nodeLibraryManager', () => ({
  initialize: vi.fn(),
  getCheckForControllerUpdate: vi.fn(),
}));
// The container runtime's inspect output, in the engine's own shape.
const { getContainerDetails, prepareContainerRuntime } = vi.hoisted(() => ({
  getContainerDetails: vi.fn(),
  prepareContainerRuntime: vi.fn(),
}));
vi.mock('../../main/containers/nodeContainers', () => ({
  ensurePackageNetwork: vi.fn(),
  getNodeNetwork: vi.fn(),
  startNodeContainer: vi.fn(),
  stopNodeContainer: vi.fn(),
  inspectNodeContainer: async (node: Node) => {
    const raw = await getContainerDetails(node.runtime.processIds);
    if (typeof raw?.State?.Running !== 'boolean')
      throw new Error('No container state.');
    return {
      running: raw.State.Running,
      labels: raw.Config?.Labels ?? {},
      mounts: [] as never[],
    };
  },
  prepareNodeStart: vi.fn(),
  removePackageNetwork: vi.fn(async () => {}),
}));
vi.mock('../../main/containers/containerMonitoring', () => ({
  startMonitoring: vi.fn(),
}));
vi.mock('../../main/containers/containerOwnership', () => ({
  assertStorageUnused: vi.fn(),
  removeNodeContainers: vi.fn(),
  verifyContainerOwnership: vi.fn(),
}));
setContainerRuntime({
  displayName: 'Podman',
  prepare: () => prepareContainerRuntime(),
  imageExists: async () => true,
  tagImage: async () => {},
  untagImage: async () => {},
} as unknown as ContainerRuntime);
vi.mock('../../main/ports', () => ({ checkNodePortsAndNotify: vi.fn() }));
vi.mock('../../main/state/nodeLibrary', () => ({
  getNodeLibrary: () => ({
    erigon: erigonSpec,
    [lighthouse.specId]: lighthouse,
  }),
}));
vi.mock('../../main/state/notifications', () => ({
  addNotification: vi.fn(),
}));

const createNode = (id: string, status = NodeStatus.stopped): Node => {
  const node: Node = {
    id,
    spec: {
      specId: id,
      displayName: id,
      execution: { defaultExecutionType: 'docker' },
    } as NodeSpecification,
    status,
    config: { configValuesMap: {} },
    runtime: {
      dataDir: `/data/${id}`,
      usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
      processIds: [`${id}-container`],
    },
    createdTimestampMs: 1,
  };
  nodes.set(id, node);
  return node;
};

const createPackage = (status = NodeStatus.stopped) => {
  const execution = createNode('geth', status);
  const consensus = createNode('lighthouse', status);
  execution.spec = structuredClone(geth) as NodeSpecification;
  consensus.spec = structuredClone(lighthouse) as NodeSpecification;
  consensus.config.configValuesMap.executionEndpoint =
    'http://host.containers.internal';
  const nodePackage = {
    id: 'ethereum',
    nodes: [],
    spec: ethereum as NodePackageSpecification,
    // Stored out of start order on purpose.
    services: [
      {
        serviceId: 'consensusClient',
        serviceName: 'Consensus Client',
        node: consensus,
      },
      {
        serviceId: 'executionClient',
        serviceName: 'Execution Client',
        node: execution,
      },
    ],
    config: { configValuesMap: {} },
    runtime: {
      dataDir: '/data/ethereum',
      usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
    },
    status,
    createdTimestampMs: 1,
  } as NodePackage;
  packages.set(nodePackage.id, nodePackage);
  return nodePackage;
};

const deferred = <T = void>() => {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

const containerDetails = (running: boolean, currentPolicy = true) => ({
  State: { Running: running },
  Config: {
    Labels: currentPolicy
      ? { [NETWORK_POLICY_LABEL]: NETWORK_POLICY_VERSION }
      : {},
  },
});

beforeEach(() => {
  for (const { id } of getJournalEntries()) finishJournalEntry(id);
  nodes.clear();
  packages.clear();
  vi.resetAllMocks();
  vi.mocked(startPodmanNode).mockImplementation(async (node) => {
    // Like a real start, record that a new version opened the data.
    const current = nodes.get(node.id);
    if (current?.runtime.upgrade) current.runtime.upgrade.ran = true;
    return [`${node.id}-container`];
  });
  vi.mocked(stopPodmanNode).mockResolvedValue();
  vi.mocked(preparePodmanStart).mockImplementation(
    async ({ id }) => `${id}-image`,
  );
  vi.mocked(getContainerDetails).mockResolvedValue(containerDetails(true));
});

describe('operations on the same node', () => {
  test('wait their turn in the order they were requested', async () => {
    createNode('geth');
    const firstStart = deferred<string[]>();
    vi.mocked(startPodmanNode).mockReturnValueOnce(firstStart.promise);

    const start = startNode('geth');
    const stop = stopNode('geth', NodeStoppedBy.user);
    const secondStart = startNode('geth');
    await tick();
    expect(stopPodmanNode).not.toHaveBeenCalled();
    expect(nodes.get('geth')?.status).toBe(NodeStatus.starting);

    firstStart.resolve(['geth-container']);
    await Promise.all([start, stop, secondStart]);
    const [firstStartCall, secondStartCall] =
      vi.mocked(startPodmanNode).mock.invocationCallOrder;
    const [stopCall] = vi.mocked(stopPodmanNode).mock.invocationCallOrder;
    expect(firstStartCall).toBeLessThan(stopCall);
    expect(stopCall).toBeLessThan(secondStartCall);
    expect(nodes.get('geth')?.status).toBe(NodeStatus.running);
  });

  test('skip a start that an earlier start already satisfied', async () => {
    createNode('geth');
    await Promise.all([startNode('geth'), startNode('geth')]);
    expect(startPodmanNode).toHaveBeenCalledTimes(1);
  });

  test('continue after an earlier operation fails', async () => {
    createNode('geth');
    vi.mocked(startPodmanNode).mockRejectedValueOnce(new Error('pull failed'));
    const failed = startNode('geth');
    const retry = startNode('geth');
    await expect(failed).rejects.toThrow('pull failed');
    await expect(retry).resolves.toMatchObject({ status: NodeStatus.running });
  });

  test('do not deadlock when a package removal queues behind a package start', async () => {
    createPackage();
    const executionStart = deferred<string[]>();
    vi.mocked(startPodmanNode).mockReturnValueOnce(executionStart.promise);

    const start = startNodePackage('ethereum');
    await tick();
    const removal = removeNodePackage('ethereum', { isDeleteStorage: false });
    await tick();
    expect(removePodmanNodeForStorage).not.toHaveBeenCalled();

    executionStart.resolve(['geth-container']);
    await start;
    await removal;
    expect(removePodmanNodeForStorage).toHaveBeenCalledTimes(2);
    expect(packages.has('ethereum')).toBe(false);
    expect(nodes.size).toBe(0);
  });

  test('hold the package and its services together', async () => {
    createPackage();
    const held = deferred();
    const holder = withNodeOperations(['geth'], () => held.promise);
    const start = startNodePackage('ethereum');
    await tick();
    expect(startPodmanNode).not.toHaveBeenCalled();
    held.resolve();
    await holder;
    await start;
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
  });
});

describe('starting a node', () => {
  test('records and reports a failure', async () => {
    createNode('geth');
    vi.mocked(startPodmanNode).mockRejectedValue(new Error('image not found'));
    await expect(startNode('geth')).rejects.toThrow(
      'geth could not start. image not found',
    );
    expect(nodes.get('geth')).toMatchObject({
      status: NodeStatus.errorStarting,
      lastError: { operation: 'start', message: 'image not found' },
    });
    expect(addNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'NodeStartErrorTitle' }),
      'geth',
    );
  });

  test('clears the previous failure after a successful start', async () => {
    createNode('geth');
    vi.mocked(startPodmanNode).mockRejectedValueOnce(new Error('offline'));
    await expect(startNode('geth')).rejects.toThrow();
    await startNode('geth');
    expect(nodes.get('geth')?.lastError).toBeUndefined();
    expect(nodes.get('geth')?.runtime.processIds).toEqual(['geth-container']);
  });
});

describe('stopping a node', () => {
  test('reports a failure instead of claiming the node stopped', async () => {
    createNode('geth', NodeStatus.running);
    vi.mocked(stopPodmanNode).mockRejectedValue(new Error('VM not running'));
    await expect(stopNode('geth', NodeStoppedBy.user)).rejects.toThrow(
      'VM not running',
    );
    expect(nodes.get('geth')).toMatchObject({
      status: NodeStatus.errorStopping,
      stoppedBy: NodeStoppedBy.user,
      lastError: { operation: 'stop', message: 'VM not running' },
    });
    expect(addNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'NodeStopErrorTitle' }),
      'geth',
    );
  });
});

describe('starting a node package', () => {
  test('starts the execution client before the consensus client', async () => {
    createPackage();
    await startNodePackage('ethereum');
    expect(vi.mocked(startPodmanNode).mock.calls.map(([n]) => n.id)).toEqual([
      'geth',
      'lighthouse',
    ]);
    expect(packages.get('ethereum')).toMatchObject({
      status: NodeStatus.running,
      lastError: undefined,
    });
  });

  test('does not report running when the consensus client fails', async () => {
    createPackage();
    vi.mocked(startPodmanNode).mockImplementation(async (node) => {
      if (node.id === 'lighthouse') throw new Error('bad flag');
      return [`${node.id}-container`];
    });
    await expect(startNodePackage('ethereum')).rejects.toThrow('bad flag');
    expect(nodes.get('geth')?.status).toBe(NodeStatus.running);
    expect(nodes.get('lighthouse')?.status).toBe(NodeStatus.errorStarting);
    expect(packages.get('ethereum')).toMatchObject({
      status: NodeStatus.errorStarting,
      lastError: {
        operation: 'start',
        serviceId: 'consensusClient',
        message: 'Lighthouse could not start. bad flag',
      },
    });
    expect(addNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'NodeStartErrorTitle' }),
      'Ethereum',
    );
  });

  test('does not start the consensus client when the execution client fails', async () => {
    createPackage();
    vi.mocked(startPodmanNode).mockRejectedValue(new Error('no disk'));
    await expect(startNodePackage('ethereum')).rejects.toThrow('no disk');
    expect(startPodmanNode).toHaveBeenCalledTimes(1);
    expect(packages.get('ethereum')?.lastError?.serviceId).toBe(
      'executionClient',
    );
  });

  test('records an execution exit while consensus is starting', async () => {
    createPackage();
    const consensus = deferred<string[]>();
    vi.mocked(startPodmanNode).mockImplementation(async (node) =>
      node.id === 'geth' ? ['geth-container'] : consensus.promise,
    );
    const starting = startNodePackage('ethereum');
    await vi.waitFor(() => {
      expect(startPodmanNode).toHaveBeenCalledTimes(2);
    });

    onContainerEvent('geth-container', 'died');
    consensus.resolve(['lighthouse-container']);

    await expect(starting).rejects.toThrow('Execution Client stopped');
    expect(nodes.get('geth')?.status).toBe(NodeStatus.errorRunning);
    expect(packages.get('ethereum')).toMatchObject({
      status: NodeStatus.errorStarting,
      lastError: { serviceId: 'executionClient' },
    });
  });

  test('detects a container that exits before the watcher can associate it with a client', async () => {
    createPackage();
    vi.mocked(getContainerDetails).mockImplementation(async ([id]) =>
      containerDetails(id !== 'geth-container'),
    );

    await expect(startNodePackage('ethereum')).rejects.toThrow(
      'Execution Client stopped',
    );
    expect(nodes.get('geth')).toMatchObject({
      status: NodeStatus.errorRunning,
      lastError: { operation: 'run' },
    });
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.errorStarting);
  });

  test('only restarts the failed service on retry', async () => {
    createPackage();
    vi.mocked(startPodmanNode).mockImplementationOnce(async () => [
      'geth-container',
    ]);
    vi.mocked(startPodmanNode).mockRejectedValueOnce(new Error('bad flag'));
    await expect(startNodePackage('ethereum')).rejects.toThrow();
    await startNodePackage('ethereum');
    expect(vi.mocked(startPodmanNode).mock.calls.map(([n]) => n.id)).toEqual([
      'geth',
      'lighthouse',
      'lighthouse',
    ]);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
  });
});

test('starting a failed client on its own updates its package', async () => {
  createPackage();
  vi.mocked(startPodmanNode).mockImplementation(async (node) => {
    if (node.id === 'lighthouse') throw new Error('bad flag');
    return [`${node.id}-container`];
  });
  await expect(startNodePackage('ethereum')).rejects.toThrow();
  vi.mocked(startPodmanNode).mockResolvedValue(['lighthouse-container']);
  await startNode('lighthouse');
  expect(packages.get('ethereum')).toMatchObject({
    status: NodeStatus.running,
    lastError: undefined,
  });
});

test('stopping one client marks the package as degraded until the client is restarted', async () => {
  createPackage(NodeStatus.running);
  await stopNode('geth', NodeStoppedBy.user);

  expect(nodes.get('lighthouse')?.status).toBe(NodeStatus.running);
  expect(packages.get('ethereum')?.status).toBe(NodeStatus.errorRunning);

  await startNode('geth');
  expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
});

describe('stopping a node package', () => {
  test('records a failed service and keeps stopping the others', async () => {
    createPackage(NodeStatus.running);
    vi.mocked(stopPodmanNode).mockImplementation(async (node) => {
      if (node.id === 'geth') throw new Error('timeout');
    });
    await expect(
      stopNodePackage('ethereum', NodeStoppedBy.user),
    ).rejects.toThrow('timeout');
    expect(nodes.get('lighthouse')?.status).toBe(NodeStatus.stopped);
    expect(packages.get('ethereum')).toMatchObject({
      status: NodeStatus.errorStopping,
      stoppedBy: NodeStoppedBy.user,
      lastError: { operation: 'stop', serviceId: 'executionClient' },
    });
  });

  test('stopping all packages continues past a failure', async () => {
    createPackage(NodeStatus.running);
    vi.mocked(stopPodmanNode).mockRejectedValue(new Error('timeout'));
    await expect(stopAllNodePackages(NodeStoppedBy.shutdown)).resolves.toBe(
      false,
    );
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.errorStopping);
  });

  test.each(['during', 'after'])(
    'shutdown stops a running client %s a partial start',
    async (timing) => {
      createPackage();
      vi.mocked(startPodmanNode)
        .mockResolvedValueOnce(['geth-container'])
        .mockRejectedValueOnce(new Error('bad flag'));

      const startFailed = expect(startNodePackage('ethereum')).rejects.toThrow(
        'bad flag',
      );
      if (timing === 'after') await startFailed;
      await stopAllNodePackages(NodeStoppedBy.shutdown);
      await startFailed;

      expect(nodes.get('geth')).toMatchObject({
        status: NodeStatus.stopped,
        stoppedBy: NodeStoppedBy.shutdown,
      });
    },
  );
});

describe('container events', () => {
  test('mark the package failed when a running client exits unexpectedly', () => {
    createPackage(NodeStatus.running);
    onContainerEvent('lighthouse-container', 'died');
    expect(nodes.get('lighthouse')).toMatchObject({
      status: NodeStatus.errorRunning,
      lastError: { operation: 'run' },
    });
    expect(packages.get('ethereum')).toMatchObject({
      status: NodeStatus.errorRunning,
      lastError: { serviceId: 'consensusClient', operation: 'run' },
    });
    expect(addNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'NodeRunErrorTitle' }),
      'Lighthouse',
    );

    onContainerEvent('lighthouse-container', 'start');
    expect(nodes.get('lighthouse')?.status).toBe(NodeStatus.running);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
  });

  test('recognize an exit during an intentional stop', async () => {
    createPackage(NodeStatus.running);
    const stop = deferred();
    vi.mocked(stopPodmanNode).mockReturnValueOnce(stop.promise);
    const stopping = stopNode('geth', NodeStoppedBy.user);
    await tick();
    onContainerEvent('geth-container', 'died');
    expect(nodes.get('geth')?.status).toBe(NodeStatus.stopping);
    stop.resolve();
    await stopping;
    expect(nodes.get('geth')?.status).toBe(NodeStatus.stopped);
  });

  test('catches an exit between streams without touching a replaced container', async () => {
    createPackage(NodeStatus.running);
    const previousExecutionState = deferred<boolean>();
    const catchUp = catchUpContainerEvents(async (id) => {
      return id === 'geth-container' ? previousExecutionState.promise : false;
    });
    const geth = nodes.get('geth') as Node;
    geth.runtime.processIds = ['replacement-geth-container'];
    previousExecutionState.resolve(false);
    await catchUp;

    expect(nodes.get('lighthouse')?.status).toBe(NodeStatus.errorRunning);
    expect(nodes.get('geth')?.status).toBe(NodeStatus.running);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.errorRunning);
  });

  test('ignore containers KindNode does not manage', () => {
    createPackage(NodeStatus.running);
    expect(() => onContainerEvent('init-container', 'died')).not.toThrow();
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
  });
});

describe('deriveNodePackageStatus', () => {
  test.each([
    [[NodeStatus.running, NodeStatus.running], NodeStatus.running],
    [[NodeStatus.stopped, NodeStatus.stopped], NodeStatus.stopped],
    [[NodeStatus.running, NodeStatus.errorRunning], NodeStatus.errorRunning],
    [
      [NodeStatus.errorStopping, NodeStatus.errorStarting],
      NodeStatus.errorStarting,
    ],
    [[NodeStatus.running, undefined], NodeStatus.error],
    [[NodeStatus.running, NodeStatus.starting], undefined],
    [[], undefined],
  ])('%j -> %s', (statuses, expected) => {
    expect(deriveNodePackageStatus(statuses)).toBe(expected);
  });
});

describe('interrupted client updates', () => {
  const interruptUpdate = () => {
    createPackage(NodeStatus.running);
    const node = nodes.get('geth') as Node;
    node.spec.version = '1.0.0';
    saveJournalEntry({
      id: node.id,
      kind: 'update-client',
      stage: 'updating',
      resources: [journalResourceFor(node)],
      targetVersion: '2.0.0',
      restart: true,
    });
    return node;
  };

  test('an explicit retry can update to the currently available newer spec', async () => {
    const node = interruptUpdate();
    vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
      ...node.spec,
      version: '3.0.0',
    });

    await expect(applyNodeUpdate(node.id)).resolves.toBe(true);

    expect(nodes.get(node.id)?.spec.version).toBe('3.0.0');
    expect(getJournalEntries()).toEqual([]);
  });

  test('a new version that fails its checks after running is stopped for repair', async () => {
    const node = interruptUpdate();
    vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
      ...node.spec,
      version: '2.0.0',
    });
    vi.mocked(verifyUpgrade).mockImplementationOnce(async () => {
      expect(getRuntime().updates.ethereum).toBe(node.id);
      throw new Error('a client stopped unexpectedly');
    });
    await expect(applyNodeUpdate(node.id)).rejects.toThrow(
      'a client stopped unexpectedly',
    );
    expect(getRuntime().updates.ethereum).toBeUndefined();
    // The update is over, so the person can act on the client.
    expect(getJournalEntries()).toEqual([]);
    const failed = nodes.get(node.id) as Node;
    // The previous version may not read data the new one opened.
    expect(failed.spec.version).toBe('2.0.0');
    expect(failed.status).toBe(NodeStatus.stopped);
    expect(failed.stoppedBy).toBe(NodeStoppedBy.user);
    expect(failed.runtime.upgrade?.failure?.message).toContain(
      'remove it and add it again to sync from scratch',
    );
    expect(addNotification).toHaveBeenCalledWith(
      NOTIFICATIONS.WARNING.CLIENT_UPDATE_NEEDS_REPAIR,
      failed.spec.displayName,
    );

    // Starting it again retries the new version and checks it again.
    await startNode(node.id);
    const retried = nodes.get(node.id) as Node;
    expect(retried.status).toBe(NodeStatus.running);
    expect(retried.runtime.upgrade).toMatchObject({ ran: true });
    expect(retried.runtime.upgrade?.failure).toBeUndefined();
  });

  test('interrupted verification defers without reporting slow startup or repair', async () => {
    const node = interruptUpdate();
    vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
      ...node.spec,
      version: '2.0.0',
    });
    vi.mocked(verifyUpgrade).mockResolvedValueOnce('interrupted');
    expect(await applyNodeUpdate(node.id)).toBe(true);
    expect(getJournalEntries()).toEqual([]);
    expect(nodes.get(node.id).runtime.upgrade?.to.specVersion).toBe('2.0.0');
    expect(nodes.get(node.id).runtime.upgrade?.failure).toBeUndefined();
    expect(addNotification).not.toHaveBeenCalledWith(
      NOTIFICATIONS.WARNING.CLIENT_UPDATE_UNVERIFIED,
      expect.anything(),
    );
  });
  test('an update still opening its database is checked later', async () => {
    const node = interruptUpdate();
    vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
      ...node.spec,
      version: '2.0.0',
    });
    vi.mocked(verifyUpgrade).mockResolvedValueOnce('pending');
    await expect(applyNodeUpdate(node.id)).resolves.toBe(true);
    expect(getJournalEntries()).toEqual([]);
    expect(nodes.get(node.id)?.status).toBe(NodeStatus.running);
    expect(nodes.get(node.id)?.runtime.upgrade).toMatchObject({
      to: { specVersion: '2.0.0' },
      from: { specVersion: '1.0.0' },
    });
    expect(addNotification).toHaveBeenCalledWith(
      NOTIFICATIONS.WARNING.CLIENT_UPDATE_UNVERIFIED,
      node.spec.displayName,
    );
  });

  test('an unavailable update can be abandoned by removing the package with Keep Data', async () => {
    const node = interruptUpdate();
    vi.mocked(getCheckForControllerUpdate).mockResolvedValue(undefined);
    await expect(applyNodeUpdate(node.id)).resolves.toBe(false);
    await expect(startNodePackage('ethereum')).rejects.toThrow('interrupted');

    await removeNodePackage('ethereum', { isDeleteStorage: false });

    expect(packages.has('ethereum')).toBe(false);
    expect(getJournalEntries()).toEqual([]);
  });

  test('retrying an interrupted update respects a later package stop', async () => {
    const node = interruptUpdate();
    vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
      ...node.spec,
      version: '2.0.0',
    });
    await stopNodePackage('ethereum', NodeStoppedBy.user);

    await applyNodeUpdate(node.id);

    expect(nodes.get(node.id)).toMatchObject({
      status: NodeStatus.stopped,
      stoppedBy: NodeStoppedBy.user,
    });
    expect(nodes.get(node.id).runtime.pendingHealthCheck).toBe(true);
    expect(verifyUpgrade).not.toHaveBeenCalled();
    expect(startPodmanNode).not.toHaveBeenCalled();
    expect(getJournalEntries()).toEqual([]);
  });

  test('a client restart failure during update is reflected in its package status', async () => {
    const node = interruptUpdate();
    vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
      ...node.spec,
      version: '2.0.0',
    });
    vi.mocked(startPodmanNode).mockRejectedValue(new Error('bad start'));

    await expect(applyNodeUpdate(node.id)).rejects.toThrow('bad start');

    expect(nodes.get(node.id)?.status).toBe(NodeStatus.errorStarting);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.errorStarting);
  });
});

describe('launch', () => {
  test('keeps an unrelated client startable when one journal entry is damaged', async () => {
    createPackage();
    const unrelated = createNode('reth');
    unrelated.stoppedBy = NodeStoppedBy.shutdown;
    const damaged = { id: 'geth', kind: 'update-client' };
    store.set('operationJournalV1', [damaged]);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockResolvedValue({
      State: { Running: false },
    });

    try {
      await reconcileAndRestartNodes();
      await expect(startNode('geth')).rejects.toThrow('could not safely read');
      expect(startPodmanNode).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: 'reth' }),
        undefined,
      );
      expect(startMonitoring).toHaveBeenCalledWith(true);
      expect(addNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'NodeOperationJournalDamagedTitle' }),
      );
      expect(store.get('operationJournalV1')).toEqual([damaged]);

      await removeNodePackage('ethereum', { isDeleteStorage: false });
      expect(store.get('damagedOperationJournalV1')).toEqual([damaged]);
      expect(store.get('operationJournalV1')).toEqual([]);
    } finally {
      store.set('operationJournalV1', []);
    }
  });

  test('an unreadable package entry also pauses direct starts of its services', async () => {
    createPackage();
    store.set('operationJournalV1', [
      { id: 'ethereum', kind: 'remove-package' },
    ]);
    try {
      await expect(startNode('geth')).rejects.toThrow('could not safely read');
      expect(startPodmanNode).not.toHaveBeenCalled();
    } finally {
      store.set('operationJournalV1', []);
    }
  });

  test('skips the VM stop if clients with unknown state cannot be stopped', async () => {
    createPackage(NodeStatus.running);
    createNode('reth', NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(false);
    await reconcileAndRestartNodes();
    expect(nodes.get('geth')?.status).toBe(NodeStatus.unknown);
    vi.mocked(stopPodmanNode).mockRejectedValue(
      new Error('runtime unavailable'),
    );
    const stopRuntime = vi.fn(async () => {});
    const quitApp = vi.fn();
    const lifecycle = createApplicationLifecycle({
      initializeNodes: vi.fn(async () => {}),
      resumeNodes: vi.fn(async () => {}),
      stopClients: stopClientsForShutdown,
      stopRuntime,
      blockNodeStarts: vi.fn(),
      quitApp,
    });

    await lifecycle.requestQuit();

    expect(
      vi
        .mocked(stopPodmanNode)
        .mock.calls.map(([node]) => node.id)
        .sort(),
    ).toEqual(['geth', 'lighthouse', 'reth']);
    expect(stopRuntime).not.toHaveBeenCalled();
    expect(quitApp).toHaveBeenCalledOnce();
  });

  test('maintenance only restores clients running before the stop', async () => {
    createPackage(NodeStatus.running);
    await stopNode('geth', NodeStoppedBy.user);
    nodes.set('reth', createNode('reth', NodeStatus.running));
    const running = new Set<string>();
    expect(await stopClientsForShutdown(undefined, running)).toBe(true);
    expect(running).toEqual(new Set(['lighthouse', 'reth']));
    await stopNode('reth', NodeStoppedBy.user);
    expect(await restoreMaintenanceClients(running)).toBe(true);
    expect(nodes.get('lighthouse').status).toBe(NodeStatus.running);
    expect(nodes.get('geth').status).toBe(NodeStatus.stopped);
    expect(nodes.get('reth').status).toBe(NodeStatus.stopped);
  });
  test('preserves a single user-stopped client across automatic restart', async () => {
    createPackage(NodeStatus.running);
    await stopNode('geth', NodeStoppedBy.user);
    await stopClientsForShutdown();
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails)
      .mockResolvedValueOnce({ State: { Running: false } })
      .mockResolvedValueOnce({ State: { Running: false } });

    await reconcileAndRestartNodes();

    expect(nodes.get('geth')).toMatchObject({
      status: NodeStatus.stopped,
      stoppedBy: NodeStoppedBy.user,
    });
    expect(
      vi.mocked(startPodmanNode).mock.calls.map(([node]) => node.id),
    ).toEqual(['lighthouse']);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.errorRunning);

    await startNodePackage('ethereum');
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
  });

  test('skips automatic package start after an interrupted update and supports an explicit retry', async () => {
    createPackage();
    const node = nodes.get('geth') as Node;
    node.spec.version = '2.0.0';
    saveJournalEntry({
      id: node.id,
      kind: 'update-client',
      stage: 'configured',
      resources: [journalResourceFor(node)],
      targetVersion: node.spec.version,
      restart: true,
    });
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockResolvedValue({
      State: { Running: false },
    });

    await reconcileAndRestartNodes();
    expect(startPodmanNode).not.toHaveBeenCalled();
    await expect(startNodePackage('ethereum')).rejects.toThrow('interrupted');
    await expect(getNodeUpdateForDisplay(node.id)).resolves.toMatchObject({
      version: '2.0.0',
    });
    await expect(applyNodeUpdate(node.id)).resolves.toBe(true);

    expect(startPodmanNode).toHaveBeenCalledOnce();
    expect(nodes.get(node.id)).toMatchObject({
      status: NodeStatus.running,
      updateAvailable: false,
    });
    expect(getJournalEntries()).toEqual([]);
  });

  const runningContainers = (ids: string[]) =>
    vi.mocked(getContainerDetails).mockImplementation(async ([id]) => {
      if (id === 'missing-container') throw new Error('no such container');
      return containerDetails(ids.includes(id));
    });

  test('refreshes old checkpoint presets without replacing the selected network or override', async () => {
    createPackage(NodeStatus.stopped);
    const node = nodes.get('lighthouse');
    const control = node.spec.configTranslation.network.uiControl;
    if (control.type !== 'select/single')
      throw new Error('Expected network selector');
    control.controlTranslations[0].config =
      'mainnet --checkpoint-sync-url https://old.example';
    node.config.configValuesMap.network = 'Mainnet';
    node.config.configValuesMap.checkpointSyncUrl = 'https://custom.example';
    await reconcileAndRestartNodes();
    const saved = nodes.get('lighthouse');
    expect(saved.spec.configTranslation.network).toEqual(
      lighthouse.configTranslation.network,
    );
    expect(saved.config.configValuesMap).toMatchObject({
      network: 'Mainnet',
      checkpointSyncUrl: 'https://custom.example',
    });
  });

  test('restarts a package after reconciling, only starting stopped clients', async () => {
    createPackage(NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    runningContainers(['geth-container', 'lighthouse-container']);
    vi.mocked(getContainerDetails)
      .mockResolvedValueOnce(containerDetails(true))
      .mockResolvedValueOnce(containerDetails(false));
    await reconcileAndRestartNodes();
    expect(vi.mocked(startPodmanNode).mock.calls.map(([n]) => n.id)).toEqual([
      'lighthouse',
    ]);
    expect(startMonitoring).toHaveBeenCalledWith(true);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
  });

  test('keeps a package the user stopped stopped', async () => {
    const nodePackage = createPackage(NodeStatus.stopped);
    nodePackage.stoppedBy = NodeStoppedBy.user;
    packages.set(nodePackage.id, nodePackage);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    runningContainers([]);
    await reconcileAndRestartNodes();
    expect(startPodmanNode).not.toHaveBeenCalled();
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.stopped);
  });

  test.each([
    [
      'both legacy clients are running',
      ['geth', 'lighthouse'],
      ['lighthouse', 'geth'],
    ],
    ['only legacy execution is running', ['geth'], ['geth']],
    ['only legacy consensus is running', ['lighthouse'], ['lighthouse']],
  ])('migrates a package when %s', async (_name, running, removalOrder) => {
    createPackage(NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockImplementation(async ([id]) => {
      if (id.startsWith('new-')) return containerDetails(true);
      return containerDetails(
        running.some((client) => id === `${client}-container`),
        false,
      );
    });
    vi.mocked(startPodmanNode).mockImplementation(async ({ id }) => [
      `new-${id}-container`,
    ]);

    await reconcileAndRestartNodes();
    expect(
      vi.mocked(removePodmanNodeForStorage).mock.calls.map(([node]) => node.id),
    ).toEqual(removalOrder);
    expect(
      vi
        .mocked(startPodmanNode)
        .mock.calls.map(([node]) => [node.id, node.runtime.dataDir]),
    ).toEqual([
      ['geth', '/data/geth'],
      ['lighthouse', '/data/lighthouse'],
    ]);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);

    await reconcileAndRestartNodes();
    expect(removePodmanNodeForStorage).toHaveBeenCalledTimes(
      removalOrder.length,
    );
    expect(startPodmanNode).toHaveBeenCalledTimes(2);
  });

  test('migration and shutdown preserve an individual client stop until a manual start', async () => {
    createPackage(NodeStatus.running);
    await stopNode('geth', NodeStoppedBy.user);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockImplementation(async ([id]) =>
      containerDetails(id === 'lighthouse-container', false),
    );
    await reconcileAndRestartNodes();
    expect(vi.mocked(preparePodmanStart).mock.calls.map(([n]) => n.id)).toEqual(
      ['lighthouse'],
    );
    expect(
      vi.mocked(removePodmanNodeForStorage).mock.calls.map(([n]) => n.id),
    ).toEqual(['lighthouse']);
    expect(vi.mocked(startPodmanNode).mock.calls.map(([n]) => n.id)).toEqual([
      'lighthouse',
    ]);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.errorRunning);
    await stopAllNodePackages(NodeStoppedBy.shutdown);
    expect(nodes.get('geth')?.stoppedBy).toBe(NodeStoppedBy.user);
    vi.mocked(getContainerDetails).mockResolvedValue(containerDetails(true));
    await startNodePackage('ethereum');
    expect(nodes.get('geth')?.stoppedBy).toBeUndefined();
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
  });

  test('leaves a healthy legacy client in place if its sibling record is missing', async () => {
    createPackage(NodeStatus.running);
    nodes.delete('lighthouse');
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockResolvedValue(
      containerDetails(true, false),
    );

    await reconcileAndRestartNodes();

    expect(verifyPodmanContainerOwnership).not.toHaveBeenCalled();
    expect(preparePodmanStart).not.toHaveBeenCalled();
    expect(removePodmanNodeForStorage).not.toHaveBeenCalled();
    expect(startPodmanNode).not.toHaveBeenCalled();
    expect(nodes.get('geth')?.status).toBe(NodeStatus.running);
    expect(packages.get('ethereum')).toMatchObject({
      status: NodeStatus.errorStarting,
      lastError: { message: 'The Consensus Client record is missing.' },
    });
  });

  test('keeps both clients running if any replacement image cannot be prepared', async () => {
    createPackage(NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockResolvedValue(
      containerDetails(true, false),
    );
    vi.mocked(preparePodmanStart)
      .mockResolvedValueOnce('geth-image')
      .mockRejectedValueOnce(new Error('consensus image unavailable offline'));

    await reconcileAndRestartNodes();

    expect(removePodmanNodeForStorage).not.toHaveBeenCalled();
    expect(startPodmanNode).not.toHaveBeenCalled();
    expect(nodes.get('geth')?.status).toBe(NodeStatus.running);
    expect(nodes.get('lighthouse')?.status).toBe(NodeStatus.running);
    expect(packages.get('ethereum')?.lastError?.message).toBe(
      'consensus image unavailable offline',
    );
  });

  test('repairs a current-policy client that exits after initial reconciliation', async () => {
    createPackage(NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails)
      .mockResolvedValueOnce(containerDetails(true))
      .mockResolvedValueOnce(containerDetails(true))
      .mockResolvedValueOnce(containerDetails(true))
      .mockResolvedValueOnce(containerDetails(false));

    await reconcileAndRestartNodes();

    expect(removePodmanNodeForStorage).not.toHaveBeenCalled();
    expect(
      vi.mocked(startPodmanNode).mock.calls.map(([node]) => node.id),
    ).toEqual(['lighthouse']);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
  });

  test('leaves both clients alone when a candidate fails ownership checks across retries', async () => {
    createPackage(NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockResolvedValue(
      containerDetails(true, false),
    );
    vi.mocked(verifyPodmanContainerOwnership).mockImplementation(
      async ({ id }) => {
        if (id === 'lighthouse')
          throw new Error('Container name refers to another container');
      },
    );

    await reconcileAndRestartNodes();
    await expect(startNodePackage('ethereum')).rejects.toThrow(
      'Container name refers to another container',
    );

    expect(verifyPodmanContainerOwnership).toHaveBeenCalledTimes(4);
    expect(preparePodmanStart).not.toHaveBeenCalled();
    expect(removePodmanNodeForStorage).not.toHaveBeenCalled();
    expect(startPodmanNode).not.toHaveBeenCalled();
    expect(nodes.get('geth')?.status).toBe(NodeStatus.running);
  });

  test('does not interrupt clients when their private network cannot be adopted', async () => {
    createPackage(NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockResolvedValue(
      containerDetails(true, false),
    );
    vi.mocked(getNodePrivateNetwork).mockReturnValue({
      name: 'kindnode-ethereum',
      packageId: 'ethereum',
      role: 'execution',
      executionNode: nodes.get('geth') as Node,
    });
    vi.mocked(ensurePrivateNetwork).mockRejectedValue(
      new Error('Network is not owned by this package.'),
    );

    await reconcileAndRestartNodes();

    expect(removePodmanNodeForStorage).not.toHaveBeenCalled();
    expect(startPodmanNode).not.toHaveBeenCalled();
    expect(packages.get('ethereum')).toMatchObject({
      status: NodeStatus.errorStarting,
      lastError: { message: 'Network is not owned by this package.' },
    });
  });

  test('migrates running standalone clients without starting stopped ones', async () => {
    createNode('standalone', NodeStatus.running);
    const stopped = createNode('user-stopped');
    stopped.stoppedBy = NodeStoppedBy.user;
    const externallyStarted = createNode(
      'externally-running',
      NodeStatus.running,
    );
    externallyStarted.stoppedBy = NodeStoppedBy.user;
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockImplementation(async ([id]) =>
      containerDetails(id !== 'user-stopped-container', false),
    );

    await reconcileAndRestartNodes();

    expect(
      vi.mocked(removePodmanNodeForStorage).mock.calls.map(([node]) => node.id),
    ).toEqual(['standalone']);
    expect(startPodmanNode).toHaveBeenCalledOnce();
    expect(startPodmanNode).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'standalone',
        runtime: expect.objectContaining({ dataDir: '/data/standalone' }),
      }),
      'standalone-image',
    );
    expect(nodes.get('user-stopped')?.status).toBe(NodeStatus.stopped);
  });

  test('leaves a running legacy client in place when its journal entry is damaged', async () => {
    createNode('standalone', NodeStatus.running);
    const damaged = [{ id: 'standalone', kind: 'update-client' }];
    store.set('operationJournalV1', damaged);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockResolvedValue(
      containerDetails(true, false),
    );
    try {
      await reconcileAndRestartNodes();
      expect(preparePodmanStart).not.toHaveBeenCalled();
      expect(removePodmanNodeForStorage).not.toHaveBeenCalled();
      expect(startPodmanNode).not.toHaveBeenCalled();
      expect(nodes.get('standalone')?.status).toBe(NodeStatus.running);
      expect(store.get('operationJournalV1')).toEqual(damaged);
    } finally {
      store.set('operationJournalV1', []);
    }
  });

  test('retries an interrupted standalone migration after relaunch', async () => {
    createNode('standalone', NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    vi.mocked(getContainerDetails).mockResolvedValue(
      containerDetails(true, false),
    );
    vi.mocked(startPodmanNode).mockRejectedValueOnce(
      new Error('replacement failed'),
    );

    await reconcileAndRestartNodes();

    expect(removePodmanNodeForStorage).toHaveBeenCalledOnce();
    expect(nodes.get('standalone')).toMatchObject({
      status: NodeStatus.errorStarting,
      runtime: { networkPolicyRestartPending: true },
    });

    await reconcileAndRestartNodes();

    expect(removePodmanNodeForStorage).toHaveBeenCalledOnce();
    expect(startPodmanNode).toHaveBeenCalledTimes(2);
    expect(nodes.get('standalone')).toMatchObject({
      status: NodeStatus.running,
      runtime: { networkPolicyRestartPending: undefined },
    });
  });

  test('keeps a package stopped when the user stopped all clients individually', async () => {
    createPackage(NodeStatus.running);
    await stopNode('geth', NodeStoppedBy.user);
    await stopNode('lighthouse', NodeStoppedBy.user);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    runningContainers([]);

    await reconcileAndRestartNodes();

    expect(startPodmanNode).not.toHaveBeenCalled();
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.stopped);
  });

  test('marks state unknown and restarts nothing when Podman is not ready', async () => {
    createPackage(NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(false);
    await reconcileAndRestartNodes();
    expect(getContainerDetails).not.toHaveBeenCalled();
    expect(startPodmanNode).not.toHaveBeenCalled();
    expect(nodes.get('geth')?.status).toBe(NodeStatus.unknown);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.unknown);
  });

  test('enables monitoring after Podman becomes ready, even if no node starts', async () => {
    createPackage(NodeStatus.running);
    vi.mocked(prepareContainerRuntime)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    runningContainers(['geth-container', 'lighthouse-container']);

    await reconcileAndRestartNodes();
    await reconcileAndRestartNodes();

    expect(vi.mocked(startMonitoring).mock.calls).toEqual([[false], [true]]);
    expect(startPodmanNode).not.toHaveBeenCalled();
  });

  test('handles missing containers and container IDs per node', async () => {
    createPackage(NodeStatus.running);
    const geth = nodes.get('geth') as Node;
    geth.runtime.processIds = ['missing-container'];
    nodes.set('geth', geth);
    const lighthouse = nodes.get('lighthouse') as Node;
    lighthouse.runtime.processIds = undefined;
    lighthouse.status = NodeStatus.starting;
    nodes.set('lighthouse', lighthouse);
    createNode('reth', NodeStatus.running);
    vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
    runningContainers(['reth-container']);
    vi.mocked(startPodmanNode).mockRejectedValue(new Error('offline'));

    await reconcileAndRestartNodes();
    expect(nodes.get('reth')?.status).toBe(NodeStatus.running);
    // The restart attempt failed, and that is recorded rather than thrown.
    expect(nodes.get('geth')?.status).toBe(NodeStatus.errorStarting);
    expect(nodes.get('lighthouse')?.status).toBe(NodeStatus.stopped);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.errorStarting);
  });
});

test('a powerMonitor resume waits for suspend to finish before restarting clients', async () => {
  createPackage(NodeStatus.running);
  createNode('reth', NodeStatus.running);
  const stop = deferred();
  vi.mocked(stopPodmanNode).mockReturnValue(stop.promise);
  vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
  vi.mocked(getContainerDetails)
    .mockResolvedValueOnce({ State: { Running: false } })
    .mockResolvedValueOnce({ State: { Running: false } })
    .mockResolvedValueOnce({ State: { Running: false } });
  initializePower();

  powerMonitor.emit('suspend');
  const startDuringSuspend = expect(
    startNodePackage('ethereum'),
  ).rejects.toThrow('suspending or shutting down');
  powerMonitor.emit('resume');
  await vi.waitFor(() => expect(stopPodmanNode).toHaveBeenCalledTimes(3));
  expect(prepareContainerRuntime).not.toHaveBeenCalled();

  stop.resolve();
  await startDuringSuspend;
  await vi.waitFor(() => {
    expect(startPodmanNode).toHaveBeenCalledTimes(3);
    expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
    expect(nodes.get('reth')?.status).toBe(NodeStatus.running);
  });
});

describe('deferred client checks', () => {
  const runningPair = () => {
    const pkg = createPackage(NodeStatus.running);
    const at = Date.now();
    for (const { node } of pkg.services) {
      nodes.get(node.id).lastStartedTimestampMs = at;
    }
    const snapshot: PackageHealth = {
      packageId: pkg.id,
      network: 'Mainnet',
      observedAt: at,
      status: 'syncing',
      syncStatus: 'syncing',
      issues: [],
      clients: Object.fromEntries<ClientHealth>(
        pkg.services.map(({ serviceId, node }): [string, ClientHealth] => [
          node.id,
          {
            nodeId: node.id,
            serviceId,
            containerStatus: NodeStatus.running,
            available: true,
            status: 'syncing',
            syncStatus: 'syncing',
            issues: [],
            reading: {
              observedAt: at,
              chainId: 1,
              peers: 8,
              current: 100,
              target: 200,
              syncing: true,
              executionOffline: false,
            },
          },
        ]),
      ),
    };
    return { snapshot, node: nodes.get('lighthouse') };
  };

  test('a saved configuration is verified once without announcing a client update', () => {
    const { snapshot, node } = runningPair();
    node.runtime.pendingHealthCheck = true;
    const stale = structuredClone(snapshot);
    stale.clients.lighthouse.reading.observedAt--;
    confirmDeferredUpdates(stale);
    expect(addNotification).not.toHaveBeenCalled();
    expect(nodes.get(node.id).runtime.pendingHealthCheck).toBe(true);

    confirmDeferredUpdates(snapshot);
    confirmDeferredUpdates(snapshot);
    expect(addNotification).toHaveBeenCalledExactlyOnceWith(
      NOTIFICATIONS.COMPLETED.CLIENT_CONFIGURATION_VERIFIED,
      node.spec.displayName,
    );
    expect(nodes.get(node.id).runtime.pendingHealthCheck).toBeUndefined();
  });

  test('a real deferred upgrade still announces the client update once', () => {
    const { snapshot, node } = runningPair();
    node.runtime.pendingHealthCheck = true;
    node.runtime.upgrade = {
      from: { id: 'old', specVersion: '1.0.0' },
      to: { id: 'new', specVersion: '2.0.0' },
      startedAtMs: snapshot.observedAt,
      ran: true,
    };
    confirmDeferredUpdates(snapshot);
    confirmDeferredUpdates(snapshot);
    expect(addNotification).toHaveBeenCalledExactlyOnceWith(
      NOTIFICATIONS.COMPLETED.CLIENT_UPDATED,
      node.spec.displayName,
    );
    expect(nodes.get(node.id).runtime.upgrade).toBeUndefined();
    expect(nodes.get(node.id).runtime.pendingHealthCheck).toBeUndefined();
  });

  test('an ordinary restart without pending checks has no success notification', () => {
    const { snapshot } = runningPair();
    confirmDeferredUpdates(snapshot);
    expect(addNotification).not.toHaveBeenCalled();
  });
});

describe('saving settings', () => {
  const withSettings = (status = NodeStatus.stopped) => {
    const node = createNode('geth', status);
    node.spec.displayName = 'Geth';
    node.spec.configTranslation = {
      httpPort: { displayName: 'HTTP port' },
      syncMode: { displayName: 'Sync mode' },
    } as unknown as Node['spec']['configTranslation'];
    node.config.configValuesMap = {
      dataDir: '/data/geth',
      httpPort: '8545',
      syncMode: 'snap',
    };
    node.config.executionType = 'docker';
    nodes.set(node.id, node);
  };

  test('reset respects locked states and preserves chain, storage and version', async () => {
    await expect(resetNodeConfig('missing')).rejects.toThrow(
      'no longer exists',
    );
    withSettings(NodeStatus.running);
    await expect(resetNodeConfig('geth')).rejects.toThrow('Stop the node');
    withSettings();
    const node = nodes.get('geth');
    Object.assign(node.config.configValuesMap, {
      network: 'Hoodi',
      chainId: '560048',
      serviceVersion: 'v1',
    });
    Object.assign(node.spec.execution, {
      input: { defaultConfig: { network: 'Mainnet', httpApis: ['eth'] } },
    });
    await resetNodeConfig('geth');
    const values = nodes.get('geth').config.configValuesMap;
    expect(values).toEqual({
      network: 'Hoodi',
      chainId: '560048',
      serviceVersion: 'v1',
      dataDir: '/data/geth',
      httpApis: ['eth'],
    });
    expect(values.httpApis).not.toBe(
      node.spec.execution.input.defaultConfig.httpApis,
    );
  });
  test.each([true, false])(
    'reset respects initial settings when initialized is %s',
    async (initialized) => {
      withSettings();
      const node = nodes.get('geth');
      node.runtime.initialized = initialized;
      node.lastStartedTimestampMs = undefined;
      Object.assign(node.spec.configTranslation, {
        syncMode: { hideFromUserAfterStart: true },
        genesis: { initCommandConfig: true },
        hidden: { hideFromUserAfterStart: true },
      });
      Object.assign(node.spec.execution, {
        input: {
          defaultConfig: {
            syncMode: 'snap',
            genesis: 'default',
            hidden: 'default',
            httpPort: '1234',
          },
        },
      });
      Object.assign(node.config.configValuesMap, {
        syncMode: 'archive',
        genesis: 'original',
      });
      await resetNodeConfig(node.id);
      const values = nodes.get('geth').config.configValuesMap;
      expect(values.syncMode).toBe(initialized ? 'archive' : 'snap');
      expect(values.genesis).toBe(initialized ? 'original' : 'default');
      expect(values.hidden).toBe(initialized ? undefined : 'default');
      expect(values.httpPort).toBe('1234');
    },
  );
  test('saving Teku heap settings with the existing default tag does not schedule an update check', async () => {
    createPackage();
    const node = nodes.get('lighthouse');
    node.spec = structuredClone(teku) as NodeSpecification;
    injectDefaultControllerConfig(node.spec);
    node.config.configValuesMap.memoryPolicy = 'Automatic';

    await updateNodeSettings(node.id, {
      serviceVersion: teku.execution.defaultImageTag,
      network: 'Mainnet',
      memoryPolicy: '6',
    });
    expect(nodes.get(node.id).config.configValuesMap.memoryPolicy).toBe('6');
    expect(nodes.get(node.id).runtime.pendingHealthCheck).toBeUndefined();

    await updateNodeSettings(node.id, { serviceVersion: 'v2.0.0' });
    expect(nodes.get(node.id).runtime.pendingHealthCheck).toBe(true);
  });

  test('merge validated values onto the stored config by ID', async () => {
    withSettings();
    await updateNodeSettings('geth', {
      httpPort: '8546',
      dataDir: '/elsewhere',
    });
    expect(nodes.get('geth')?.config).toEqual({
      executionType: 'docker',
      configValuesMap: {
        dataDir: '/data/geth',
        httpPort: '8546',
        syncMode: 'snap',
      },
    });
  });

  test('reject keys the current spec does not have', async () => {
    withSettings();
    await expect(
      updateNodeSettings('geth', { httpPort: '1', removedFlag: 'x' }),
    ).rejects.toThrow('The setting removedFlag is not available for Geth');
    expect(nodes.get('geth')?.config.configValuesMap.httpPort).toBe('8545');
  });

  test('reject invalid values and running nodes', async () => {
    withSettings();
    await expect(
      updateNodeSettings('geth', { httpPort: 8546 }),
    ).rejects.toThrow('not valid');
    await expect(updateNodeSettings('geth', null)).rejects.toThrow('not valid');
    withSettings(NodeStatus.running);
    await expect(
      updateNodeSettings('geth', { httpPort: '8546' }),
    ).rejects.toThrow('Stop the node');
  });

  test('wait for a pending start and then refuse', async () => {
    withSettings();
    const start = deferred<string[]>();
    vi.mocked(startPodmanNode).mockReturnValueOnce(start.promise);
    const starting = startNode('geth');
    const save = updateNodeSettings('geth', { httpPort: '8546' });
    start.resolve(['geth-container']);
    await starting;
    await expect(save).rejects.toThrow('Stop the node');
  });
});

test('a failed manual package start still requests both clients on the next launch', async () => {
  createPackage(NodeStatus.running);
  await stopNodePackage('ethereum', NodeStoppedBy.user);
  vi.mocked(startPodmanNode).mockRejectedValueOnce(
    new Error('temporary outage'),
  );
  await expect(startNodePackage('ethereum')).rejects.toThrow(
    'temporary outage',
  );
  vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
  vi.mocked(getContainerDetails)
    .mockResolvedValueOnce({ State: { Running: false } })
    .mockResolvedValueOnce({ State: { Running: false } });
  await reconcileAndRestartNodes();
  expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
  expect(nodes.get('lighthouse')?.stoppedBy).toBeUndefined();
});

test('a damaged package removal blocks a child update before any changes', async () => {
  createPackage(NodeStatus.running);
  const node = nodes.get('geth') as Node;
  node.spec.version = '1.0.0';
  const damaged = [{ kind: 'remove-package', id: 'ethereum' }];
  store.set('operationJournalV1', damaged);
  vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
    ...node.spec,
    version: '2.0.0',
  });
  try {
    await expect(applyNodeUpdate('geth')).rejects.toThrow(
      'could not safely read',
    );
    expect(stopPodmanNode).not.toHaveBeenCalled();
    expect(nodes.get('geth')).toEqual(node);
    expect(store.get('operationJournalV1')).toEqual(damaged);
  } finally {
    store.set('operationJournalV1', []);
  }
});

test('a new version that fails to start goes back to the previous version', async () => {
  createPackage(NodeStatus.running);
  const node = nodes.get('geth') as Node;
  node.spec.version = '1.0.0';
  node.config.configValuesMap.serviceVersion = 'v1.0.0';
  vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
    ...node.spec,
    version: '2.0.0',
  });
  const start = deferred<string[]>();
  vi.mocked(startPodmanNode).mockReturnValueOnce(start.promise);
  const updating = applyNodeUpdate('geth');
  await vi.waitFor(() => expect(startPodmanNode).toHaveBeenCalledOnce());
  const starting = startNodePackage('ethereum');
  start.reject(new Error('bad start'));

  // The new version never opened the data, so going back is safe.
  await expect(updating).resolves.toBe(false);
  const restored = nodes.get('geth') as Node;
  expect(restored.spec.version).toBe('1.0.0');
  expect(restored.config.configValuesMap.serviceVersion).toBe('v1.0.0');
  expect(restored.status).toBe(NodeStatus.running);
  expect(restored.updateAvailable).toBe(true);
  expect(restored.runtime.upgrade).toBeUndefined();
  expect(addNotification).toHaveBeenCalledWith(
    NOTIFICATIONS.WARNING.CLIENT_ROLLED_BACK,
    expect.stringContaining('bad start'),
  );
  expect(getJournalEntries()).toEqual([]);
  // A package start queued behind the update sees the restored client.
  await starting;
  expect(packages.get('ethereum')?.status).toBe(NodeStatus.running);
});

test('a failed pre-update stop releases the new journal entry', async () => {
  createPackage(NodeStatus.running);
  const client = nodes.get('geth');
  vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
    ...client.spec,
    version: '2.0.0',
  });
  vi.mocked(stopPodmanNode).mockRejectedValueOnce(new Error('VM offline'));
  await expect(applyNodeUpdate('geth')).rejects.toThrow('before updating');
  expect(getJournalEntries()).toEqual([]);
  expect(nodes.get('geth').status).toBe(NodeStatus.errorStopping);
});
test('retrying a version that failed goes back to the image that worked', async () => {
  createPackage(NodeStatus.running);
  const node = nodes.get('geth') as Node;
  node.runtime.pinnedImageId = 'sha256:old';
  node.runtime.image = { reference: 'sha256:old', id: 'sha256:old' };
  node.updateAvailable = true;
  // A pinned client with no newer spec retries the image its tag names.
  vi.mocked(getCheckForControllerUpdate).mockResolvedValue(node.spec);
  vi.mocked(startPodmanNode).mockRejectedValueOnce(new Error('bad start'));

  await expect(applyNodeUpdate('geth')).resolves.toBe(false);

  const restored = nodes.get('geth') as Node;
  expect(restored.runtime.pinnedImageId).toBe('sha256:old');
  expect(restored.status).toBe(NodeStatus.running);
  expect(restored.updateAvailable).toBe(true);
  expect(addNotification).toHaveBeenCalledWith(
    NOTIFICATIONS.WARNING.CLIENT_ROLLED_BACK,
    expect.stringContaining('bad start'),
  );
  expect(addNotification).not.toHaveBeenCalledWith(
    NOTIFICATIONS.COMPLETED.CLIENT_UPDATED,
    expect.anything(),
  );
  expect(getJournalEntries()).toEqual([]);
});

test('an update timeout restores stopped packages while another stop is stalled', async () => {
  createPackage(NodeStatus.running);
  createNode('standalone', NodeStatus.running);
  const hung = deferred();
  vi.mocked(stopPodmanNode).mockImplementation(async (node) =>
    node.id === 'standalone' ? hung.promise : undefined,
  );
  vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
  vi.mocked(getContainerDetails).mockImplementation(async ([id]) =>
    containerDetails(
      nodes.get(id.split('-')[0])?.status === NodeStatus.running,
    ),
  );
  const lifecycle = createApplicationLifecycle(
    {
      initializeNodes: vi.fn(),
      resumeNodes: async () => {
        await reconcileAndRestartNodes();
      },
      stopClients: stopClientsForShutdown,
      stopRuntime: vi.fn(),
      blockNodeStarts: vi.fn(),
      quitApp: vi.fn(),
    },
    25,
  );
  try {
    await expect(lifecycle.requestQuit(vi.fn())).rejects.toThrow('timed out');
    await vi.waitFor(() =>
      expect(packages.get('ethereum')?.status).toBe(NodeStatus.running),
    );
    expect(nodes.get('standalone')?.status).toBe(NodeStatus.stopping);
    expect(startPodmanNode).toHaveBeenCalledTimes(2);
  } finally {
    hung.resolve();
  }
  await vi.waitFor(() =>
    expect(nodes.get('standalone')?.status).toBe(NodeStatus.running),
  );
  expect(startPodmanNode).toHaveBeenCalledTimes(3);
});

test('launch preserves Erigon 2 flags with the saved thorax image', async () => {
  const node = createNode('erigon');
  node.spec.execution = {
    ...erigonSpec.execution,
    imageName: 'docker.io/thorax/erigon',
    defaultImageTag: '2.59.3',
  } as NodeSpecification['execution'];
  node.spec.configTranslation = {
    syncMode: {
      displayName: 'Sync mode',
      uiControl: {
        type: 'select/single',
        controlTranslations: [{ value: 'full', config: '--prune=hrtc' }],
      },
    },
  };
  vi.mocked(prepareContainerRuntime).mockResolvedValue(true);
  await reconcileAndRestartNodes();
  expect(
    buildCliArgs({
      configTranslationMap: nodes.get('erigon')?.spec.configTranslation,
      configValuesMap: { syncMode: 'full' },
    }),
  ).toEqual(['--prune=hrtc']);
});

test('rejects an incompatible proposed pair before stopping or journalling either client', async () => {
  createPackage(NodeStatus.running);
  const node = nodes.get('geth');
  const incompatible = structuredClone(node.spec);
  incompatible.version = '3.0.0';
  incompatible.configTranslation.network = undefined;
  vi.mocked(getCheckForControllerUpdate).mockResolvedValue(incompatible);
  await expect(applyNodeUpdate(node.id)).rejects.toThrow(
    'must support and use',
  );
  expect(stopPodmanNode).not.toHaveBeenCalled();
  expect(startPodmanNode).not.toHaveBeenCalled();
  expect(getJournalEntries()).toEqual([]);
  expect(nodes.get(node.id)).toEqual(node);
});

test('refuses a legacy Erigon 2 to 3 update before stopping the saved client', async () => {
  const node = createNode('erigon', NodeStatus.running);
  node.spec = structuredClone(erigonSpec) as NodeSpecification;
  node.spec.execution = {
    ...erigonSpec.execution,
    imageName: 'docker.io/thorax/erigon',
    defaultImageTag: '2.59.3',
  } as NodeSpecification['execution'];
  const proposed = structuredClone(erigonSpec) as NodeSpecification;
  proposed.version = '2.0.0';
  vi.mocked(getCheckForControllerUpdate).mockResolvedValue(proposed);
  await expect(applyNodeUpdate(node.id)).rejects.toThrow('Erigon 3');
  expect(stopPodmanNode).not.toHaveBeenCalled();
  expect(startPodmanNode).not.toHaveBeenCalled();
  expect(getJournalEntries()).toEqual([]);
});

test('a failed recovery stop prevents rollback and records the stop error', async () => {
  createPackage(NodeStatus.running);
  const node = nodes.get('geth') as Node;
  node.spec.version = '1.0.0';
  vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
    ...node.spec,
    version: '2.0.0',
  });
  vi.mocked(stopPodmanNode)
    .mockResolvedValueOnce()
    .mockRejectedValueOnce(new Error('unreachable'));
  vi.mocked(verifyUpgrade).mockRejectedValueOnce(new Error('network mismatch'));
  await expect(applyNodeUpdate(node.id)).rejects.toThrow('unreachable');
  expect(stopPodmanNode).toHaveBeenCalledTimes(2);
  expect(startPodmanNode).toHaveBeenCalledOnce();
  expect(nodes.get(node.id)).toMatchObject({
    status: NodeStatus.errorStopping,
    stoppedBy: NodeStoppedBy.user,
    lastError: { operation: 'stop' },
    runtime: {
      upgrade: { failure: { message: expect.stringContaining('unreachable') } },
    },
  });
  expect(getJournalEntries()).toEqual([]);
  expect(addNotification).toHaveBeenCalledWith(
    NOTIFICATIONS.WARNING.NODE_STOP_ERROR,
    'Geth',
  );
});

test('a second failed update never rolls back past a version that ran', async () => {
  createPackage(NodeStatus.running);
  const node = nodes.get('geth') as Node;
  node.spec.version = '2.0.0';
  node.runtime.image = {
    reference: 'geth:latest',
    id: 'sha256:second',
    version: 'v1.16.0',
  };
  node.runtime.dataVersion = 'v1.16.0';
  node.runtime.upgrade = {
    from: {
      specVersion: '2.0.0',
      reference: 'geth:latest',
      id: 'sha256:first',
      version: 'v1.14.0',
    },
    to: { specVersion: '2.0.0', ...node.runtime.image },
    startedAtMs: 1,
    ran: true,
  };
  vi.mocked(getCheckForControllerUpdate).mockResolvedValue({
    ...node.spec,
    version: '3.0.0',
  });
  vi.mocked(startPodmanNode).mockRejectedValueOnce(new Error('pull failed'));
  await expect(applyNodeUpdate(node.id)).rejects.toThrow('pull failed');
  expect(startPodmanNode).toHaveBeenCalledOnce();
  expect(nodes.get(node.id)?.runtime.pinnedImageId).toBeUndefined();
  expect(nodes.get(node.id)?.runtime.upgrade).toMatchObject({
    ran: true,
    rollbackBlocked: true,
    failure: { message: expect.stringContaining('earlier unverified version') },
  });
});
