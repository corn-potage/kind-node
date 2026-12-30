import { afterEach, expect, test, vi } from 'vitest';
import ethereum from '../../common/NodeSpecs/ethereum/ethereum-v1.0.0.json';
import geth from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import lighthouse from '../../common/NodeSpecs/lighthouse/lighthouse-v1.0.0.json';
import type { Reading } from '../../common/health';
import type Node from '../../common/node';
import { type NodePackage, NodeStatus } from '../../common/node';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../../common/nodeSpec';
import {
  UPGRADE_CHECK_WAIT_MS,
  pairConnected,
  verifyUpgrade,
} from '../../main/clientVersionManager';
import {
  type Observation,
  type Progress,
  cycleMs,
  evaluate,
} from '../../main/health/evaluate';
import { createHealthMonitor } from '../../main/health/monitor';
import { createSnapSampler, snapProgress } from '../../main/health/nethermind';
import { publicHeight, readClient, requestJson } from '../../main/health/rpc';
import {
  getRuntime,
  publish,
  subscribeRuntime,
} from '../../main/health/runtime';
import { setNodeStartsBlocked } from '../../main/nodeOperations';

const slot = 12345678;
const timestamp = 1606824023 + slot * 12;
const now = timestamp * 1000;
const execution: Reading = {
  observedAt: now,
  block: 21800000,
  timestamp,
  current: 21800000,
  target: 21800000,
  syncing: false,
  peers: 10,
  chainId: 1,
};
const beacon: Reading = {
  ...execution,
  current: slot,
  target: slot,
  distance: 0,
  executionOffline: false,
  optimistic: false,
};
const observations = (): Observation[] => [
  {
    serviceId: 'executionClient',
    nodeId: 'el',
    containerStatus: NodeStatus.running,
    reading: { ...execution },
  },
  {
    serviceId: 'consensusClient',
    nodeId: 'cl',
    containerStatus: NodeStatus.running,
    reading: { ...beacon },
  },
];
const runtime = (id: string): Node['runtime'] => ({
  dataDir: '/test',
  processIds: [id],
  usage: { syncedBlock: 0, cpuPercent: [], diskGBs: [], memoryBytes: [] },
});
const pair = observations().map(({ serviceId, nodeId }) => ({
  serviceId,
  serviceName: serviceId,
  node: {
    id: nodeId,
    createdTimestampMs: 1,
    config: {
      configValuesMap: { httpPort: nodeId === 'el' ? '8545' : '5052' },
    },
    runtime: runtime(nodeId),
    status: NodeStatus.running,
    spec: (nodeId === 'el' ? geth : lighthouse) as NodeSpecification,
  } as Node,
}));
const pkg = {
  id: 'eth',
  createdTimestampMs: 1,
  status: NodeStatus.running,
  nodes: [] as Node[],
  spec: ethereum as NodePackageSpecification,
  runtime: runtime('eth'),
  services: pair,
  config: { configValuesMap: { network: 'Mainnet' } },
} as NodePackage;
const snapshot = (
  data = observations(),
  at = now,
  history = new Map<string, Progress>(),
) => evaluate('eth', 'Mainnet', data, history, now - 60000, at);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  publish({ kind: 'health', id: pkg.id });
});

test('requires two recent and mutually consistent local heads', () => {
  const data = observations();
  expect(snapshot(data).status).toBe('synced');
  data[0].reading.timestamp -= 120;
  data[1].reading.timestamp -= 120;
  expect(snapshot(data).status).toBe('unknown');
  expect(snapshot(observations(), now + 31000).status).not.toBe('synced');
  const skew = observations();
  skew[1].reading.current -= 100;
  expect(snapshot(skew).status).not.toBe('synced');
  const mismatch = observations();
  mismatch[1].reading.block -= 100;
  expect(snapshot(mismatch).issues).toContain('divergentHeads');
  const noRpc = observations();
  noRpc[1].reading = undefined;
  const result = evaluate(
    'eth',
    'Mainnet',
    noRpc,
    new Map(),
    now - 90000,
    now,
    execution.block,
  );
  expect(result.issues).toContain('rpcUnavailable');
  expect(result.clients.cl.available).toBe(false);
  expect(result.status).toBe('degraded');
});

test.each([
  [{ chainId: 560048 }, 'degraded'],
  [{ executionOffline: true }, 'degraded'],
  [{ optimistic: true }, 'syncing'],
  [{ distance: 8 }, 'syncing'],
  [{ syncing: true }, 'syncing'],
  [{ peers: 0 }, 'connecting'],
  [{ timestamp: timestamp + 100 }, 'degraded'],
] as const)('handles beacon flags %j', (flags, status) => {
  const data = observations();
  Object.assign(data[1].reading, flags);
  expect(snapshot(data).status).toBe(status);
});

test('shows connecting immediately after restart, then syncing as soon as either client reports progress', () => {
  const data = observations();
  for (const obs of data) obs.reading = undefined;
  const check = (at: number) =>
    evaluate('eth', 'Mainnet', data, new Map(), now, at);
  expect(check(now)).toMatchObject({
    status: 'connecting',
    issues: [],
  });
  data[0].reading = { ...execution, syncing: true };
  expect(check(now + 1000)).toMatchObject({
    status: 'syncing',
    syncStatus: 'syncing',
    issues: [],
    clients: {
      el: { syncStatus: 'syncing' },
      cl: { syncStatus: 'connecting' },
    },
  });
  const later = now + 61_000;
  data[0].reading.observedAt = later;
  expect(check(later)).toMatchObject({
    status: 'degraded',
    syncStatus: 'syncing',
    issues: ['rpcUnavailable'],
  });
  data[1].reading = { ...beacon, chainId: 560048, observedAt: later };
  expect(check(later)).toMatchObject({
    status: 'degraded',
    syncStatus: 'unknown',
    issues: ['networkMismatch'],
  });
});

test('recognizes an advancing stale head even when a client reports syncing false', () => {
  const data = observations();
  const history = new Map<string, Progress>();
  data[0].reading.timestamp -= 120;
  expect(evaluate('eth', 'Mainnet', data, history, now, now)).toMatchObject({
    status: 'connecting',
    clients: { el: { syncStatus: 'connecting' } },
  });
  data[0].reading.current++;
  data[0].reading.block++;
  data[0].reading.timestamp += 12;
  expect(snapshot(data, now + cycleMs, history)).toMatchObject({
    syncStatus: 'syncing',
    clients: { el: { syncStatus: 'syncing' } },
  });
  const nextPoll = now + 2 * cycleMs;
  for (const obs of data) obs.reading.observedAt = nextPoll;
  expect(snapshot(data, nextPoll, history).syncStatus).toBe('syncing');
  const stalled = now + cycleMs + 20 * 60_000;
  for (const obs of data) obs.reading.observedAt = stalled;
  expect(snapshot(data, stalled, history).status).toBe('stalled');
});

test('advancing execution heads count even when the sync counter is flat', () => {
  const data = observations();
  const history = new Map<string, Progress>();
  data[0].reading.syncing = true;
  snapshot(data, now, history);
  const later = now + 1200000;
  for (const obs of data) obs.reading.observedAt = later;
  data[0].reading.block++;
  data[1].reading.current += 100;
  data[1].reading.timestamp += 1200;
  expect(snapshot(data, later, history).status).toBe('syncing');
});

test('observes a stalled sync, low peers and subsequent recovery', () => {
  const data = observations();
  const history = new Map<string, Progress>();
  data[0].reading.syncing = true;
  data[0].reading.peers = 2;
  expect(snapshot(data, now, history).status).toBe('syncing');
  const later = now + 1200000;
  for (const obs of data) obs.reading.observedAt = later;
  const unhealthy = snapshot(data, later, history);
  expect(unhealthy.issues).toEqual(
    expect.arrayContaining(['lowPeers', 'stalled']),
  );
  expect(unhealthy.status).toBe('stalled');
  data[0].reading.current++;
  data[0].reading.peers = 8;
  data[1].reading.current += 100;
  data[1].reading.timestamp += 1200;
  expect(snapshot(data, later, history).status).toBe('syncing');
});

test('keeps sync and health separate when low peers degrade the pair', () => {
  const data = observations();
  const history = new Map<string, Progress>();
  data[0].reading.peers = 2;
  snapshot(data, now, history);

  const later = now + 5 * 60_000;
  for (const { reading } of data) {
    reading.observedAt = later;
    reading.timestamp += 5 * 60;
  }
  data[1].reading.current += 25;
  data[1].reading.target += 25;
  expect(snapshot(data, later, history)).toMatchObject({
    status: 'degraded',
    syncStatus: 'synced',
    issues: ['lowPeers'],
    clients: { el: { status: 'degraded', syncStatus: 'synced' } },
  });
  data[0].reading.syncing = true;
  expect(snapshot(data, later, history)).toMatchObject({
    status: 'degraded',
    syncStatus: 'syncing',
    clients: { el: { status: 'degraded', syncStatus: 'syncing' } },
  });
});

test('reports resource pressure and OOM without changing lifecycle state', () => {
  const data = observations();
  data[0].resource = { at: now, freeDisk: 4, memory: 55 };
  data[1].resource = { at: now, memory: 43 };
  expect(snapshot(data).issues).toEqual(['lowDisk', 'lowMemory']);
  data[0].containerStatus = NodeStatus.errorRunning;
  data[0].resource.oom = true;
  expect(snapshot(data).issues).toEqual(['oom']);
  expect(snapshot(data).clients.el.containerStatus).toBe(
    NodeStatus.errorRunning,
  );
});

test('one cycle serves multiple readers and remains active with no window', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv('KINDNODE_PUBLIC_RPC', '1');
  const read = vi.fn(async (node: Node) => ({
    ...(node.id === 'el' ? execution : beacon),
    observedAt: Date.now(),
  }));
  const reference = vi.fn(async () => {
    throw new Error('offline');
  });
  const monitor = createHealthMonitor(read, reference);
  const first = subscribeRuntime(vi.fn());
  const second = subscribeRuntime(vi.fn());
  const stop = monitor.start(
    () => [pkg],
    () => pair.map((s) => s.node),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(getRuntime().packages.eth.status).toBe('synced');
  expect(read).toHaveBeenCalledTimes(2);
  first();
  second();
  await vi.advanceTimersByTimeAsync(cycleMs);
  expect(getRuntime().packages.eth.observedAt).toBe(now + cycleMs);
  expect(read).toHaveBeenCalledTimes(4);
  stop();
  await vi.advanceTimersByTimeAsync(cycleMs);
  expect(read).toHaveBeenCalledTimes(4);
  expect(getRuntime().packages.eth).toBeUndefined();
});

test.each(['stop', 'restart', 'port'])(
  'discards late results after %s',
  async (change) => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const nodes = structuredClone(pair.map((s) => s.node));
    const late = Promise.withResolvers<Reading>();
    const read = vi
      .fn(async (node: Node, _signal: AbortSignal) =>
        node.id === 'el' ? { ...execution, peers: 7 } : beacon,
      )
      .mockReturnValueOnce(late.promise);
    const monitor = createHealthMonitor(read);
    monitor.reconcile([pkg], nodes, true);
    monitor.reconcile([pkg], nodes, true);
    expect(read).toHaveBeenCalledTimes(2);
    if (change === 'stop') nodes[0].status = NodeStatus.stopped;
    else if (change === 'restart')
      nodes[0].runtime.processIds = ['replacement'];
    else nodes[0].config.configValuesMap.httpPort = '8548';
    monitor.reconcile([pkg], nodes);
    expect(read.mock.calls[0][1].aborted).toBe(true);
    expect(read.mock.calls.filter(([node]) => node.id === 'cl')).toHaveLength(
      1,
    );
    late.resolve(execution);
    await vi.advanceTimersByTimeAsync(0);
    expect(getRuntime().packages.eth.clients.el.reading?.peers).toBe(
      change === 'stop' ? undefined : 7,
    );
    monitor.reconcile([], []);
  },
);

test('upgrade waits for new observations, allows sync and rejects disconnected pairs', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const data = observations();
  data[0].reading.syncing = true;
  const fresh = snapshot(structuredClone(data));
  expect(pairConnected(pkg, fresh, now + 1, now + 1)).toBe(false);
  expect(pairConnected(pkg, fresh, now, now)).toBe(true);
  data[1].reading.executionOffline = true;
  const disconnected = snapshot(data);
  expect(pairConnected(pkg, disconnected, now, now)).toBe(false);
  const paused = verifyUpgrade(pkg, now);
  setNodeStartsBlocked(true);
  try {
    await vi.advanceTimersByTimeAsync(1000);
    await expect(paused).resolves.toBe('interrupted');
  } finally {
    setNodeStartsBlocked(false);
  }
  const result = verifyUpgrade(pkg, now);
  publish({ kind: 'health', id: 'eth', value: disconnected });
  publish({ kind: 'health', id: 'eth', value: fresh });
  await expect(result).resolves.toBe('verified');

  // A pair that is still opening its database is checked again later,
  // not treated as a failed update.
  const slow = verifyUpgrade(pkg, now);
  publish({ kind: 'health', id: 'eth', value: disconnected });
  await vi.advanceTimersByTimeAsync(60000);
  publish({ kind: 'health', id: 'eth', value: disconnected });
  await vi.advanceTimersByTimeAsync(UPGRADE_CHECK_WAIT_MS - 60000);
  await expect(slow).resolves.toBe('pending');
  expect(vi.getTimerCount()).toBe(0);

  // A client that stops is a definite failure.
  const crashed = structuredClone(observations());
  crashed[0].containerStatus = NodeStatus.errorRunning;
  const failed = expect(verifyUpgrade(pkg, now)).rejects.toThrow(
    'a client stopped unexpectedly',
  );
  publish({ kind: 'health', id: 'eth', value: snapshot(crashed) });
  await failed;
  expect(vi.getTimerCount()).toBe(0);
});

test('translates beacon progress and preserves unknown execution connectivity', async () => {
  const sync: Record<string, unknown> = {
    head_slot: '500',
    sync_distance: '50',
    is_syncing: true,
    is_optimistic: true,
    el_offline: false,
  };
  let partialHead = false;
  let headOptimistic: unknown = true;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      expect(url.startsWith('http://127.0.0.1:5052/eth/')).toBe(true);
      const data = url.endsWith('syncing')
        ? sync
        : url.endsWith('spec')
          ? { DEPOSIT_CHAIN_ID: '1' }
          : url.endsWith('head')
            ? partialHead
              ? { message: {} }
              : {
                  message: {
                    slot: '500',
                    body: {
                      execution_payload_header: {
                        block_number: '25',
                        timestamp: '1000',
                      },
                    },
                  },
                }
            : { connected: '6' };
      return Response.json({ data, execution_optimistic: headOptimistic });
    }),
  );
  const read = () => readClient(pair[1].node, new AbortController().signal);
  await expect(read()).resolves.toMatchObject({
    current: 500,
    block: 25,
    timestamp: 1000,
    target: 550,
    peers: 6,
    optimistic: true,
  });
  partialHead = true;
  await expect(read()).resolves.toMatchObject({
    current: 500,
    target: 550,
    syncing: true,
    block: undefined,
    timestamp: undefined,
  });
  partialHead = false;
  sync.is_optimistic = false;
  await expect(read()).resolves.toMatchObject({ optimistic: true });
  headOptimistic = 'invalid';
  await expect(read()).resolves.toMatchObject({
    syncing: true,
    block: undefined,
    timestamp: undefined,
  });
  headOptimistic = true;
  sync.el_offline = undefined;
  await expect(read()).resolves.toMatchObject({ executionOffline: undefined });
  sync.el_offline = 'invalid';
  await expect(read()).rejects.toThrow('flag');
});

test('rejects bad JSON-RPC data and validates the optional reference network', async () => {
  const results: Record<string, unknown> = {
    eth_chainId: '0x1',
    net_peerCount: '0xa',
    eth_syncing: false,
    eth_getBlockByNumber: { number: '0xa', timestamp: '0x10' },
  };
  const fetcher = vi.fn(async (_url: string, options: RequestInit) =>
    Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: results[JSON.parse(String(options.body)).method],
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const signal = new AbortController().signal;
  await expect(readClient(pair[0].node, signal)).resolves.toMatchObject({
    block: 10,
    current: 10,
    peers: 10,
    chainId: 1,
  });
  results.eth_syncing = { currentBlock: '0x4', highestBlock: '0xA' };
  results.eth_getBlockByNumber = { number: null };
  await expect(readClient(pair[0].node, signal)).resolves.toMatchObject({
    current: 4,
    target: 10,
    syncing: true,
    block: undefined,
  });
  results.net_peerCount = '0x5junk';
  await expect(readClient(pair[0].node, signal)).rejects.toThrow('quantity');
  results.eth_syncing = null;
  await expect(readClient(pair[0].node, signal)).rejects.toThrow('JSON-RPC');
  await expect(publicHeight('Hoodi', signal)).resolves.toBeUndefined();
  expect(fetcher.mock.calls.at(-1)[0]).toBe(
    'https://ethereum-hoodi-rpc.publicnode.com',
  );
});

test('retries a transient status only once and respects cancellation', async () => {
  const fetcher = vi.fn(async () => new Response('', { status: 503 }));
  vi.stubGlobal('fetch', fetcher);
  const controller = new AbortController();
  await expect(
    requestJson('http://127.0.0.1', controller.signal),
  ).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(2);
  controller.abort();
  await expect(
    requestJson('http://127.0.0.1', controller.signal),
  ).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('Nethermind Snap progress resets the stall timer, repeated ranges and announcements do not', () => {
  const data = observations().slice(0, 1);
  data[0].reading.syncing = true;
  const history = new Map<string, Progress>();
  const check = (minutes: number, percent: string) => {
    const at = now + minutes * 60000;
    data[0].reading.observedAt = at;
    data[0].snap = snapProgress(
      `Snap State Ranges (Phase 1 of 2): ( 5 %)\n\x1b[96mSnap\x1b[97m State Ranges (Phase 1 of 2): ( \x1b[33m${percent} %\x1b[97m)\nReceived New Block: 26737493`,
    );
    return evaluate('el', 'Mainnet', data, history, now, at);
  };
  expect(check(0, '7.02').status).toBe('syncing');
  expect(check(20, '7.03').status).toBe('syncing');
  expect(check(40, '7.03').status).toBe('stalled');
  expect(check(41, '7.04').status).toBe('syncing');
  expect(snapProgress('Received ForkChoice 26737492')).toBeUndefined();
});
test('log sampling is throttled and never blocks RPC', async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => 'Snap State Ranges (Phase 2 of 2): ( 11.2 %)');
  const sample = createSnapSampler(read);
  expect(sample('id', 0)).toBeUndefined();
  await vi.advanceTimersByTimeAsync(0);
  expect(sample('id', 15000)).toBe(111.2);
  expect(read).toHaveBeenCalledOnce();
});
