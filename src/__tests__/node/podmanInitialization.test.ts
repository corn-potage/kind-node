import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { beforeEach, expect, test, vi } from 'vitest';
import reth from '../../common/NodeSpecs/reth/reth-v1.0.0.json';
import type Node from '../../common/node';
import { NodeStatus } from '../../common/node';
import type { NodeSpecification } from '../../common/nodeSpec';
import { catchUpContainerEvents } from '../../main/containerEvents';
import * as metricsPolling from '../../main/podman/metricsPolling';
import {
  createRunCommand,
  onExit,
  startMonitoring,
  startPodmanNode,
} from '../../main/podman/podman';
import { execPromise } from '../../main/podman/podman-desktop/podman-cli';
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
vi.mock('../../main/podman/metricsPolling', () => ({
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
}));
vi.mock('../../main/podman/managedStorageUserNamespace', () => ({
  escapeVolumePath: (value: string) => value,
  getManagedStorageUserNamespace: () => '',
}));
vi.mock('../../main/ports', () => ({
  assignPortsToNode: vi.fn((node: Node) => node),
}));
vi.mock('../../main/state/nodes', () => ({
  updateNode: (node: Node) => nodes.set(node.id, structuredClone(node)),
}));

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
const commands: string[] = [];
const mockPodman = (failures: RegExp[] = []) =>
  vi.mocked(execPromise).mockImplementation(async (command: string) => {
    commands.push(command);
    if (failures.some((failure) => failure.test(command))) {
      throw new Error(`failed: ${command}`);
    }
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
  expect(assignPortsToNode).not.toHaveBeenCalled();
  // The init container is cleaned up even though it failed.
  expect(commands.some((c) => c.includes('container rm'))).toBe(true);

  commands.length = 0;
  mockPodman();
  await expect(startPodmanNode(nodes.get('hub') as Node)).resolves.toEqual([
    'container-id',
  ]);
  expect(commands.filter((c) => INIT_RUN.test(c))).toHaveLength(1);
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

vi.mock('../../main/podman/removal', () => ({
  removePodmanNodeForStorage: vi.fn(),
}));

test.each(['Mainnet', 'Hoodi', 'Sepolia'])(
  'Reth %s uses the mounted folder for its database',
  (network) => {
    const node = createNode();
    node.spec = reth as NodeSpecification;
    node.config.configValuesMap = { network };
    const command = createRunCommand(node);
    const target = reth.execution.input.docker.containerVolumePath;
    expect(command).toContain(`:${target}`);
    expect(command).toContain(`--datadir ${target}`);
    expect(command).toContain(`--chain ${network.toLowerCase()}`);
  },
);

test('Reth restart stops before replacement if storage is unverified', async () => {
  const { removePodmanNodeForStorage } = await import(
    '../../main/podman/removal'
  );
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
