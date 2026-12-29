import { beforeEach, expect, test, vi } from 'vitest';
import type Node from '../../common/node';
import { NodeStatus } from '../../common/node';
import type { NodeSpecification } from '../../common/nodeSpec';
import {
  buildInitSpec,
  buildRunSpec,
} from '../../main/containers/containerSpec';
import {
  prepareNodeStart,
  startNodeContainer,
  stopNodeContainer,
} from '../../main/containers/nodeContainers';
import {
  type ContainerRuntime,
  type ContainerSpec,
  setContainerRuntime,
} from '../../main/containers/runtime';
import { parseContainerDetails } from '../../main/podman/podmanArgs';

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/containers/containerMonitoring', () => ({
  ensureContainerEventWatch: vi.fn(),
}));
vi.mock('../../main/ports', () => ({
  assignPortsToNode: vi.fn(async (node: Node) => node),
}));
vi.mock('../../main/state/nodePackages', () => ({
  getNodePackageByServiceNodeId: vi.fn(),
}));
vi.mock('../../main/state/nodes', () => ({
  getNode: vi.fn(),
  updateNode: vi.fn(),
}));

const node = (): Node => ({
  id: 'node-1',
  spec: {
    specId: 'client',
    displayName: 'Client',
    execution: {
      executionTypes: ['docker'],
      defaultExecutionType: 'docker',
      imageName: 'example/client',
      defaultImageTag: 'v1',
      input: {
        docker: { containerVolumePath: '/data', initNodeCommand: 'init' },
      },
    },
  } as unknown as NodeSpecification,
  status: NodeStatus.stopped,
  config: { configValuesMap: {} },
  runtime: {
    dataDir: '/storage/client',
    usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
  },
  createdTimestampMs: 1,
});

const fakeRuntime = () => {
  const runs: ContainerSpec[] = [];
  const runtime = {
    displayName: 'Fake',
    list: vi.fn(async (): Promise<{ id: string; names: string[] }[]> => []),
    inspect: vi.fn(async () => ({ mounts: [] })),
    prepare: vi.fn(async () => true),
    imageExists: vi.fn(async () => false),
    pullImage: vi.fn(async () => {}),
    run: vi.fn(async (spec: ContainerSpec) => {
      runs.push(spec);
      return spec.detached ? 'container-id' : '';
    }),
    stop: vi.fn(async (_reference: string) => {}),
    inspectImage: vi.fn(async (_reference: string) => ({
      id: 'sha256:image-1',
      digests: [] as string[],
      labels: {} as Record<string, string>,
    })),
    tagImage: vi.fn(async (_id: string, _reference: string) => {}),
    untagImage: vi.fn(async (_reference: string) => {}),
  };
  setContainerRuntime(runtime as unknown as ContainerRuntime);
  return { runtime, runs };
};

beforeEach(() => {
  vi.clearAllMocks();
  setContainerRuntime(undefined);
});

test('starts a node through any runtime: init first, then the client', async () => {
  const { runtime, runs } = fakeRuntime();
  await expect(startNodeContainer(node())).resolves.toEqual(['container-id']);
  expect(runtime.prepare).toHaveBeenCalledOnce();
  expect(runtime.pullImage).toHaveBeenCalledWith('example/client:v1');
  expect(runs.map(({ detached }) => detached)).toEqual([false, true]);
  expect(runs.map(({ image }) => image)).toEqual([
    'sha256:image-1',
    'sha256:image-1',
  ]);
  expect(runs[0].command[0]).toBe('init');
  expect(runs[1].volumes).toEqual([
    {
      source: '/storage/client',
      target: '/data',
      options: process.platform === 'linux' ? 'z' : undefined,
    },
  ]);
});

test('reuses a local image found before the start', async () => {
  const { runtime } = fakeRuntime();
  runtime.imageExists.mockResolvedValue(true);
  const prepared = await prepareNodeStart(node());
  const started = {
    ...node(),
    runtime: { ...node().runtime, initialized: true },
  };
  await startNodeContainer(started, prepared);
  expect(runtime.pullImage).not.toHaveBeenCalled();
});

test('only stops verified IDs and tolerates external removal', async () => {
  const { runtime } = fakeRuntime();
  const client = node();
  client.runtime.processIds = ['abc'];
  await stopNodeContainer(client);
  expect(runtime.stop).not.toHaveBeenCalled();
  runtime.list.mockResolvedValueOnce([{ id: 'other', names: ['client-1'] }]);
  await expect(stopNodeContainer(client)).rejects.toThrow('ownership');
  expect(runtime.stop).not.toHaveBeenCalled();
  runtime.list.mockResolvedValueOnce([{ id: 'abc', names: ['renamed'] }]);
  await stopNodeContainer(client);
  expect(runtime.stop).toHaveBeenCalledWith('abc', { ignoreMissing: true });
});

test('run and init specs share mounts and ports but only run joins a network', () => {
  const network = {
    name: 'kindnode-pkg',
    packageId: 'pkg',
    role: 'execution' as const,
    executionNode: node(),
  };
  const run = buildRunSpec(node(), network);
  const init = buildInitSpec(node(), network);
  expect(init.volumes).toEqual(run.volumes);
  expect(init.ports).toEqual(run.ports);
  expect(run.network).toEqual({ name: 'kindnode-pkg', alias: 'execution' });
  expect(init.network).toBeUndefined();
  expect(Object.keys(run.labels)).toContain('io.kindnode.network-policy');
});

test('container details fail closed when Podman output is unreadable', () => {
  expect(() => parseContainerDetails({})).toThrow('container state');
  expect(() =>
    parseContainerDetails({ State: { Running: true }, Mounts: 'bad' }),
  ).toThrow('container mounts');
  expect(
    parseContainerDetails({
      Id: 'abc',
      Image: 'sha256:1',
      State: { Running: false, OOMKilled: true, ExitCode: 137 },
      Config: { Labels: { a: 'b', n: 1 }, Cmd: ['node'] },
      Mounts: null,
    }),
  ).toEqual({
    id: 'abc',
    running: false,
    oomKilled: true,
    exitCode: 137,
    imageId: 'sha256:1',
    image: undefined,
    labels: { a: 'b' },
    command: ['node'],
    mounts: [],
  });
});
