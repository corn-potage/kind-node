import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { totalDiskUsage } from '../../common/health';
import type Node from '../../common/node';
import { NodeStatus } from '../../common/node';
import { getUsedDiskSpace } from '../../main/files';
import { getRuntime, subscribeRuntime } from '../../main/health/runtime';
import { pollMetrics } from '../../main/podman/metricsPolling';

const { nodes, write } = vi.hoisted(() => ({
  nodes: new Map<string, Node>(),
  write: vi.fn(),
}));
vi.mock('../../main/state/nodes', () => ({
  getNodes: () => [...nodes.values()].map((n) => structuredClone(n)),
  getNode: (id: string) => nodes.get(id),
  updateNodeUsage: write,
  updateNode: write,
}));
vi.mock('../../main/state/nodePackages', () => ({}));
vi.mock('../../main/state/store', () => ({ default: { set: write } }));
vi.mock('../../main/logger', () => ({ default: { error: vi.fn() } }));
vi.mock('../../main/files', () => ({
  getUsedDiskSpace: vi.fn(async () => 11),
}));
vi.mock('../../main/podman/metrics', () => ({
  getAllContainerMetrics: async () => [
    { ContainerID: 'cid', PercCPU: 12, MemPerc: 45 },
  ],
}));
vi.mock('../../main/podman/podman', () => ({
  getContainerDetails: async () => ({ State: { OOMKilled: true } }),
}));

const create = (id: string, status: NodeStatus) => {
  const node = {
    id,
    config: { executionType: 'docker' },
    status,
    runtime: {
      processIds: ['cid'],
      dataDir: tmpdir(),
      usage: { syncedBlock: 19 },
    },
  } as Node;
  nodes.clear();
  nodes.set(id, node);
  return node;
};
test('a metrics poll sends only one sample and does not mutate stored state', async () => {
  const node = create('a', NodeStatus.running);
  const original = structuredClone(node);
  const listener = vi.fn();
  const off = subscribeRuntime(listener);
  await pollMetrics(new AbortController().signal);
  off();
  expect(listener).toHaveBeenCalledExactlyOnceWith({
    kind: 'resources',
    id: 'a',
    value: expect.objectContaining({
      cpu: 12,
      memory: 45,
      disk: 11,
      freeDisk: expect.any(Number),
    }),
  });
  expect(node).toEqual(original);
  expect(write).not.toHaveBeenCalled();
});
test('late disk scans cannot resurrect stopped clients', async () => {
  const node = create('b', NodeStatus.running);
  vi.mocked(getUsedDiskSpace).mockImplementationOnce(async () => {
    node.status = NodeStatus.stopped;
    return 4;
  });
  await pollMetrics(new AbortController().signal);
  expect(getRuntime().resources.b).toBeUndefined();
});
test('uses inspected OOM state for a crashed container', async () => {
  create('c', NodeStatus.errorRunning);
  await pollMetrics(new AbortController().signal);
  expect(getRuntime().resources.c[0].oom).toBe(true);
});

test('measures stopped data once even after the container is gone', async () => {
  const node = create('stopped', NodeStatus.stopped);
  node.runtime.processIds = [];
  vi.mocked(getUsedDiskSpace).mockClear();
  const { signal } = new AbortController();
  await pollMetrics(signal);
  await pollMetrics(signal);
  expect(getUsedDiskSpace).toHaveBeenCalledOnce();
  expect(getRuntime().resources.stopped[0].disk).toBe(11);
});

test('a changed data directory invalidates an outstanding scan', async () => {
  const node = create('moved', NodeStatus.stopped);
  vi.mocked(getUsedDiskSpace).mockImplementationOnce(async () => {
    node.runtime.dataDir = '/different';
    return 4;
  });
  await pollMetrics(new AbortController().signal);
  expect(getRuntime().resources.moved).toBeUndefined();
});

test('only sums complete measurements, including zero', () => {
  expect(totalDiskUsage([10, undefined])).toBeUndefined();
  expect(totalDiskUsage([0, 0])).toBe(0);
  expect(totalDiskUsage([10, 5])).toBe(15);
});
