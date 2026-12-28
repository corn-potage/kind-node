import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { beforeEach, expect, test, vi } from 'vitest';
import reth from '../../common/NodeSpecs/reth/reth-v1.0.0.json';
import type Node from '../../common/node';
import { NodeStatus } from '../../common/node';
import type { NodeSpecification } from '../../common/nodeSpec';
import { catchUpContainerEvents } from '../../main/containerEvents';
import {
  onExit,
  startMonitoring,
} from '../../main/containers/containerMonitoring';
import { removeNodeContainers as removePodmanNodeForStorage } from '../../main/containers/containerOwnership';
import * as metricsPolling from '../../main/containers/metricsPolling';
import {
  ensurePackageNetwork as ensurePrivateNetwork,
  prepareNodeStart as preparePodmanStart,
  removePackageNetwork as removePrivateNetwork,
  startNodeContainer as startPodmanNode,
} from '../../main/containers/nodeContainers';
import { setContainerRuntime } from '../../main/containers/runtime';
import { execPromise } from '../../main/podman/podman-desktop/podman-cli';
import { podmanRuntime } from '../../main/podman/podmanRuntime';
import { assignPortsToNode } from '../../main/ports';

const { nodes } = vi.hoisted(() => ({ nodes: new Map<string, Node>() }));

vi.mock('node:child_process', () => ({
  // podman events watcher
  spawn: vi.fn(() =>
    Object.assign(new EventEmitter(), {
      stdout: {},
      stderr: { on: vi.fn() },
    }),
  ),
}));
vi.mock('node:readline', () => ({
  createInterface: () => ({ on: vi.fn(), close: vi.fn() }),
}));
vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../../wdio.conf', () => ({ config: {} }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../main/messenger.js', () => ({ CHANNELS: {}, send: vi.fn() }));
vi.mock('../../main/containerEvents', () => ({
  catchUpContainerEvents: vi.fn(async () => {}),
  onContainerEvent: vi.fn(),
}));
vi.mock('../../main/processExit', () => ({ killChildProcess: vi.fn() }));
vi.mock('../../main/podman/machine', () => ({ getKindNodeMachine: vi.fn() }));
vi.mock('../../main/containers/metricsPolling', () => ({
  initialize: vi.fn(),
  onExit: vi.fn(),
}));
vi.mock('../../main/podman/podman-env-path', () => ({
  getPodmanEnvWithPath: vi.fn(),
}));
vi.mock('../../main/podman/start', () => ({
  default: vi.fn(),
  onStartUp: vi.fn(),
}));
vi.mock('../../main/podman/podman-desktop/podman-cli', () => ({
  execPromise: vi.fn(),
  getPodmanCli: (): string => 'podman',
}));
vi.mock('../../main/podman/managedStorageUserNamespace', () => ({
  assertVolumePath: (value: string) => value,
  getManagedStorageUserNamespace: (): string[] => [],
}));
vi.mock('../../main/containers/containerOwnership', () => ({
  removeNodeContainers: vi.fn(),
}));
vi.mock('../../main/ports', () => ({
  assignPortsToNode: vi.fn((node: Node) => node),
}));
vi.mock('../../main/state/nodePackages', () => ({
  getNodePackageByServiceNodeId: vi.fn(),
}));
vi.mock('../../main/state/nodes', () => ({
  getNode: vi.fn(),
  updateNode: (node: Node) => nodes.set(node.id, structuredClone(node)),
}));

setContainerRuntime(podmanRuntime);

const createNode = (runtime: Partial<Node['runtime']> = {}): Node => ({
  id: 'hub',
  spec: {
    specId: 'hub',
    displayName: 'Hub',
    execution: {
      executionTypes: ['docker'],
      defaultExecutionType: 'docker',
      imageName: 'example/hub',
      input: {
        docker: {
          containerVolumePath: '/data',
          initNodeCommand: 'init',
        },
      },
    },
  } as unknown as NodeSpecification,
  status: NodeStatus.starting,
  config: { configValuesMap: {} },
  runtime: {
    dataDir: '/storage/hub',
    usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
    ...runtime,
  },
  createdTimestampMs: 1,
});

const INIT_RUN = / run -q --name /;
const MAIN_RUN = / run -q -d /;
const IMAGE = JSON.stringify({ Id: 'sha256:image', RepoDigests: [] });
const commands: string[] = [];
const mockPodman = (failures: RegExp[] = []) =>
  vi.mocked(execPromise).mockImplementation(async (_cli, args = []) => {
    const command = ` ${args.join(' ')}`;
    commands.push(command);
    if (failures.some((failure) => failure.test(command))) {
      throw new Error(`failed: ${command}`);
    }
    if (command.startsWith(' image inspect ')) return IMAGE;
    return MAIN_RUN.test(command) ? 'container-id' : '';
  });

beforeEach(() => {
  nodes.clear();
  commands.length = 0;
  vi.clearAllMocks();
});

test('starts one watcher when Podman is ready, reconnects, and cancels retry on quit', async () => {
  vi.useFakeTimers();
  try {
    startMonitoring(false);
    expect(spawn).not.toHaveBeenCalled();

    startMonitoring(true);
    startMonitoring(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(metricsPolling.initialize).toHaveBeenCalledTimes(1);

    vi.mocked(spawn).mock.results[0].value.emit('close', 1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(spawn).toHaveBeenCalledTimes(2);
    vi.mocked(spawn).mock.results[1].value.emit('spawn');
    expect(catchUpContainerEvents).toHaveBeenCalledOnce();

    vi.mocked(spawn).mock.results[1].value.emit('close', 0);
    onExit();
    await vi.advanceTimersByTimeAsync(5000);
    expect(spawn).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test('a failed init command fails the start and runs again next time', async () => {
  mockPodman([INIT_RUN]);
  await expect(startPodmanNode(createNode())).rejects.toThrow(
    'Initialization failed',
  );
  expect(nodes.get('hub')?.runtime).not.toMatchObject({
    initialized: true,
  });
  expect(nodes.get('hub')?.runtime.initCommandCompleted).toBeUndefined();
  expect(assignPortsToNode).toHaveBeenCalledOnce();
  // The init container is cleaned up even though it failed.
  expect(removePodmanNodeForStorage).toHaveBeenCalledTimes(2);

  commands.length = 0;
  mockPodman();
  await expect(startPodmanNode(nodes.get('hub') as Node)).resolves.toEqual([
    'container-id',
  ]);
  expect(commands.filter((c) => INIT_RUN.test(c))).toHaveLength(1);
  const launches = commands.filter((command) => command.startsWith(' run '));
  expect(launches).toHaveLength(2);
  for (const command of launches) {
    expect(command).toContain('--pull=never');
    expect(command).toContain('sha256:image');
    expect(command).not.toContain('example/hub:latest');
  }
  expect(nodes.get('hub')?.runtime).toMatchObject({
    initCommandCompleted: true,
    portsAssigned: true,
    initialized: true,
  });
});

test('a completed init stage is not repeated when the main container fails', async () => {
  mockPodman([MAIN_RUN]);
  await expect(startPodmanNode(createNode())).rejects.toThrow();
  expect(nodes.get('hub')?.runtime).toMatchObject({
    initCommandCompleted: true,
    portsAssigned: true,
    initialized: true,
  });

  commands.length = 0;
  mockPodman();
  await startPodmanNode(nodes.get('hub') as Node);
  expect(commands.some((c) => INIT_RUN.test(c))).toBe(false);
  expect(assignPortsToNode).toHaveBeenCalledTimes(1);
});

test('nodes initialized by earlier versions skip setup', async () => {
  mockPodman();
  await startPodmanNode(createNode({ initialized: true }));
  expect(commands.some((c) => INIT_RUN.test(c))).toBe(false);
  expect(assignPortsToNode).not.toHaveBeenCalled();
});

test('refuses to adopt or remove a network with another owner', async () => {
  vi.mocked(execPromise).mockResolvedValue(
    JSON.stringify([
      {
        name: 'kindnode-app-package',
        id: 'existing-network',
        labels: { 'io.kindnode.package': 'other-package' },
      },
    ]),
  );

  await expect(
    ensurePrivateNetwork({
      name: 'kindnode-app-package',
      packageId: 'app-package',
      role: 'execution',
      executionNode: createNode(),
    }),
  ).rejects.toThrow('is not owned by this node package');
  await expect(removePrivateNetwork('app-package')).rejects.toThrow(
    'is not owned by this node package',
  );
  expect(vi.mocked(execPromise).mock.calls.map(([, args]) => args)).toEqual([
    ['network', 'ls', '--format', 'json'],
    ['network', 'ls', '--format', 'json'],
  ]);
});

test('removes an owned network using the inspected ID', async () => {
  vi.mocked(execPromise)
    .mockResolvedValueOnce(
      JSON.stringify([
        {
          name: 'kindnode-app-package',
          id: 'owned-network',
          labels: { 'io.kindnode.package': 'app-package' },
        },
      ]),
    )
    .mockResolvedValueOnce('');

  await removePrivateNetwork('app-package');
  expect(execPromise).toHaveBeenLastCalledWith(
    'podman',
    ['network', 'rm', 'owned-network'],
    { shell: false },
  );
});

test('normal start and retry both refuse a container with unverified ownership', async () => {
  mockPodman();
  vi.mocked(removePodmanNodeForStorage)
    .mockRejectedValueOnce(
      new Error('Podman name now refers to a different container'),
    )
    .mockRejectedValueOnce(
      new Error('Podman name now refers to a different container'),
    );
  const node = createNode({ initialized: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await expect(startPodmanNode(node)).rejects.toThrow(
      'Podman name now refers to a different container',
    );
  }

  expect(removePodmanNodeForStorage).toHaveBeenCalledTimes(2);
  expect(
    commands.some((command) => / (stop|container rm|run) /.test(command)),
  ).toBe(false);
});

test('reuses an image that preflight found locally without pulling it again', async () => {
  mockPodman();
  const node = createNode({ initialized: true });

  const image = await preparePodmanStart(node);
  await startPodmanNode(node, image);

  expect(commands).toContain(` image exists ${image}`);
  expect(commands.some((command) => command.includes(' pull '))).toBe(false);
});

test('Reth restart stops before replacement if storage is unverified', async () => {
  const node = createNode();
  node.spec = reth as NodeSpecification;
  mockPodman();
  vi.mocked(removePodmanNodeForStorage).mockRejectedValueOnce(
    new Error('unsafe storage'),
  );
  await expect(startPodmanNode(node)).rejects.toThrow('unsafe storage');
  expect(
    commands.some((c) => c.includes('container rm') || MAIN_RUN.test(c)),
  ).toBe(false);
});

test('reallocates a port taken between the host probe and Podman bind just once', async () => {
  const node = createNode({ initialized: true });
  node.spec.configTranslation = {};
  node.config.configValuesMap.httpPort = '8545';
  vi.mocked(execPromise).mockImplementation(async (_cli, args = []) => {
    if (args[0] === 'run')
      throw new Error('bind 127.0.0.1:8545: address already in use');
    return args[0] === 'image' && args[1] === 'inspect' ? IMAGE : '';
  });
  await expect(startPodmanNode(node)).rejects.toThrow('address already in use');
  expect(assignPortsToNode).toHaveBeenCalledTimes(2);
  expect(assignPortsToNode).toHaveBeenLastCalledWith(node, 8545);
  expect(removePodmanNodeForStorage).toHaveBeenCalledTimes(2);
});
