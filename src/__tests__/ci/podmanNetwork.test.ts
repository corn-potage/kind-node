import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import gethSpec from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import tekuSpec from '../../common/NodeSpecs/teku/teku-v1.0.0.json';
import type Node from '../../common/node';
import { type NodePackage, NodeStatus, createNode } from '../../common/node';
import type { NodeSpecification } from '../../common/nodeSpec';
import { pairConnected } from '../../main/clientVersionManager';
import { getPrivateNetworkForNode } from '../../main/containers/networkPolicy';
import {
  ensurePackageNetwork as ensurePrivateNetwork,
  removePackageNetwork as removePrivateNetwork,
} from '../../main/containers/nodeContainers';
import { setContainerRuntime } from '../../main/containers/runtime';
import { evaluate } from '../../main/health/evaluate';
import { readClient } from '../../main/health/rpc';
import { runCommand } from '../../main/podman/podman';
import { podmanRuntime } from '../../main/podman/podmanRuntime';
import { prepareTekuCheckpoint } from '../../main/podman/tekuCheckpoint';
import { createRunArgs } from '../fixtures/containerArgs';

/**
 * Runs a real Geth container with the arguments KindNode builds and checks
 * the network policy: RPC only on 127.0.0.1, the Engine API only on the
 * package's private network and only with the JWT secret.
 *
 * Opt-in, because it pulls images and starts containers:
 *   KINDNODE_REAL_PODMAN_TEST=1 npm run testCi -- podmanNetwork
 * It uses its own container, network and ports and removes only those.
 */
const enabled = process.env.KINDNODE_REAL_PODMAN_TEST === '1';

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}));
vi.mock('../../main/messenger.js', () => ({ CHANNELS: {}, send: vi.fn() }));
vi.mock('../../main/containerEvents', () => ({ onContainerEvent: vi.fn() }));
vi.mock('../../main/processExit', () => ({ killChildProcess: vi.fn() }));
vi.mock('../../main/podman/machine', () => ({ getKindNodeMachine: vi.fn() }));
vi.mock('../../main/containers/metricsPolling', () => ({
  initialize: vi.fn(),
}));
vi.mock('../../main/podman/start', () => ({
  default: vi.fn(),
  onStartUp: vi.fn(),
}));
vi.mock('../../main/ports', () => ({ assignPortsToNode: vi.fn() }));
vi.mock('../../main/state/nodes', () => ({
  updateNode: vi.fn(),
  getNode: vi.fn(),
}));
vi.mock('../../main/state/nodePackages', () => ({
  getNodePackageByServiceNodeId: vi.fn(),
}));

setContainerRuntime(podmanRuntime);

const runId = randomUUID().slice(0, 8);
const ports = { http: '28545', ws: '28546', engine: '28551', p2p: '30393' };
const containers: string[] = [];
let dataDir = '';
let jwtSecret = '';
let network: ReturnType<typeof getPrivateNetworkForNode>;

const base64Url = (value: Buffer | string) =>
  Buffer.from(value).toString('base64url');
const engineJwt = (secretHex: string) => {
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const claims = base64Url(
    JSON.stringify({ iat: Math.floor(Date.now() / 1000) }),
  );
  const signature = createHmac('sha256', Buffer.from(secretHex, 'hex'))
    .update(`${header}.${claims}`)
    .digest('base64url');
  return `${header}.${claims}.${signature}`;
};

const rpcBody = (method: string) =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] });

/** Runs curl in a throwaway container on the given network. */
const curlFrom = async (networkName: string, args: string[]) => {
  const name = `kindnode-test-curl-${runId}-${containers.length}`;
  containers.push(name);
  return runCommand([
    'run',
    '--rm',
    '--name',
    name,
    '--network',
    networkName,
    'docker.io/curlimages/curl:latest',
    '-s',
    '-o',
    '/dev/null',
    '-w',
    '%{http_code}',
    '-m',
    '5',
    ...args,
  ]);
};

const fetchStatus = async (url: string, init?: RequestInit) => {
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(3000),
    });
    return response.status;
  } catch {
    return 'unreachable';
  }
};

const lanAddress = () =>
  Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry && entry.family === 'IPv4' && !entry.internal)
    ?.address;

describe.runIf(enabled)('network policy with real Podman', () => {
  let geth: Node;

  beforeAll(async () => {
    // Spaces, quotes and $ in the path must reach Podman literally.
    dataDir = await mkdtemp(path.join(tmpdir(), `kindnode net $HOME "q" 'x' `));
    jwtSecret = randomBytes(32).toString('hex');
    await writeFile(path.join(dataDir, 'jwtsecret'), jwtSecret, {
      mode: 0o600,
    });
    geth = createNode({
      id: `test-${runId}`,
      spec: structuredClone(gethSpec) as NodeSpecification,
      runtime: {
        dataDir,
        usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
      },
      initialConfigFromUser: {
        httpPort: ports.http,
        webSocketsPort: ports.ws,
        enginePort: ports.engine,
        p2pPorts: ports.p2p,
      },
    });
    geth.status = NodeStatus.stopped;
    const consensus = { id: `consensus-${runId}` } as Node;
    const nodePackage = {
      id: `test-${runId}`,
      services: [
        { serviceId: 'executionClient', node: { id: geth.id } },
        { serviceId: 'consensusClient', node: { id: consensus.id } },
      ],
    } as unknown as NodePackage;
    const records = new Map([geth, consensus].map((node) => [node.id, node]));
    network = getPrivateNetworkForNode(geth, nodePackage, (id) =>
      records.get(id),
    );
    if (!network) throw new Error('Expected a private network.');
    await ensurePrivateNetwork(network);
    const args = createRunArgs(geth, network);
    containers.push(args[args.indexOf('--name') + 1]);
    await runCommand(args);

    // Wait for Geth's HTTP RPC to answer.
    for (let i = 0; i < 60; i++) {
      const status = await fetchStatus(`http://127.0.0.1:${ports.http}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: rpcBody('eth_chainId'),
      });
      if (status === 200) return;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error('Geth RPC did not start.');
  }, 300_000);

  afterAll(async () => {
    for (const name of containers) {
      await runCommand(['rm', '--force', '--ignore', name]).catch(() => {});
    }
    if (network) await removePrivateNetwork(network.packageId).catch(() => {});
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  }, 120_000);

  test('reads chain identity, peers and progress through the health monitor RPCs', async () => {
    const reading = await readClient(geth, AbortSignal.timeout(10000));
    expect(reading.chainId).toBe(1);
    expect(reading.peers).toBeGreaterThanOrEqual(0);
    expect(reading.current).toBeGreaterThanOrEqual(0);
    expect(reading.version).toMatch(/geth/i);
  }, 15000);

  test.runIf(process.env.KINDNODE_REAL_PAIR_TEST === '1')(
    'verifies Geth and Teku during startup without waiting for sync',
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'kindnode-beacon-'));
      const spec = structuredClone(tekuSpec) as NodeSpecification;
      const teku = createNode({
        id: `teku-${runId}`,
        spec,
        runtime: {
          dataDir: dir,
          usage: {
            diskGBs: [],
            memoryBytes: [],
            cpuPercent: [],
            syncedBlock: 0,
          },
        },
        initialConfigFromUser: { httpPort: '25052', p2pPorts: '29000' },
      });
      const pkg = {
        id: network.packageId,
        config: { configValuesMap: { network: 'Mainnet' } },
        services: [
          { serviceId: 'executionClient', node: { id: geth.id } },
          { serviceId: 'consensusClient', node: { id: teku.id } },
        ],
      } as unknown as NodePackage;
      // Use the bundled mainnet checkpoint. Keep the
      // test short and prevent the beacon client joining the peer network.
      const args = createRunArgs(teku, {
        ...network,
        role: 'consensus',
      });
      args.push('--p2p-enabled=false');
      const name = args[args.indexOf('--name') + 1];
      const started = Date.now();
      try {
        await writeFile(path.join(dir, 'jwtsecret'), jwtSecret, {
          mode: 0o600,
        });
        const container = await runCommand(args);
        try {
          await vi.waitFor(
            async () => {
              const observations = await Promise.all(
                [
                  { serviceId: 'executionClient', node: geth },
                  { serviceId: 'consensusClient', node: teku },
                ].map(async ({ serviceId, node }) => ({
                  serviceId,
                  nodeId: node.id,
                  containerStatus: NodeStatus.running,
                  reading: await readClient(node, AbortSignal.timeout(9000)),
                })),
              );
              const snapshot = evaluate(
                pkg.id,
                'Mainnet',
                observations,
                new Map(),
                started,
                Date.now(),
              );
              expect(snapshot.status).not.toBe('synced');
              expect(pairConnected(pkg, snapshot, started, Date.now())).toBe(
                true,
              );
            },
            { timeout: 60000, interval: 2000 },
          );
        } catch (error) {
          const state = await runCommand([
            'inspect',
            container,
            '--format',
            '{{.State.Status}}',
          ]);
          throw new Error(
            `Teku container ${name} was ${state}. ${String(error)}`,
          );
        } finally {
          await runCommand(['rm', '--force', '--ignore', container]);
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    100000,
  );

  test('mounts a storage path with spaces and shell characters', async () => {
    const entries = await readdir(dataDir);
    expect(entries).toContain('geth');
  });

  test('publishes peer ports on all interfaces and RPC on 127.0.0.1', async () => {
    const mappings = await runCommand(['port', containers[0]]);
    expect(mappings).toContain(`${ports.http}/tcp -> 127.0.0.1:${ports.http}`);
    expect(mappings).toMatch(
      new RegExp(`${ports.p2p}/tcp -> 0\\.0\\.0\\.0:${ports.p2p}`),
    );
    expect(mappings).toMatch(
      new RegExp(`${ports.p2p}/udp -> 0\\.0\\.0\\.0:${ports.p2p}`),
    );
    expect(mappings).not.toContain(ports.engine);
  });

  test('answers RPC on this computer but not from the network', async () => {
    const status = await fetchStatus(`http://127.0.0.1:${ports.http}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rpcBody('eth_chainId'),
    });
    expect(status).toBe(200);
    const address = lanAddress();
    if (address) {
      expect(await fetchStatus(`http://${address}:${ports.http}`)).toBe(
        'unreachable',
      );
    }
    expect(await fetchStatus(`http://127.0.0.1:${ports.engine}`)).toBe(
      'unreachable',
    );
  });

  test('serves the Engine API on the private network with the JWT only', async () => {
    const url = `http://execution:${ports.engine}`;
    const request = [
      '-X',
      'POST',
      '-H',
      'Content-Type: application/json',
      '--data',
      rpcBody('engine_exchangeCapabilities'),
    ];
    const name = network?.name as string;
    expect(
      await curlFrom(name, [
        ...request,
        '-H',
        `Authorization: Bearer ${engineJwt(jwtSecret)}`,
        url,
      ]),
    ).toBe('200');
    expect(await curlFrom(name, [...request, url])).toBe('401');
    expect(
      await curlFrom(name, [
        ...request,
        '-H',
        `Authorization: Bearer ${engineJwt(randomBytes(32).toString('hex'))}`,
        url,
      ]),
    ).toBe('401');
  }, 120_000);
});

// Uses an already installed image. No peer network, host ports, real node
// data or execution client are needed to exercise finalized-state loading.
test.runIf(process.env.KINDNODE_REAL_TEKU_TEST === '1')(
  'boots Teku offline from a staged EthStaker checkpoint',
  async () => {
    vi.mocked(app.getPath).mockReturnValue(tmpdir());
    const node = createNode({
      id: `checkpoint-${runId}`,
      spec: structuredClone(tekuSpec) as NodeSpecification,
      runtime: {
        dataDir: '/unused',
        usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
      },
    });
    const staged = await prepareTekuCheckpoint(
      node,
      createRunArgs(node),
      podmanRuntime.recentLogs,
    );
    expect(staged).toBeDefined();
    try {
      await writeFile(
        path.join(staged.directory, 'test-jwt'),
        randomBytes(32).toString('hex'),
        { mode: 0o600, flag: 'wx' },
      );
      const args = createRunArgs(node, undefined, staged.directory);
      const mount = args.find((arg) => arg.startsWith(`${staged.directory}:`));
      const initial = args.find((arg) => arg.startsWith('--initial-state='));
      const id = await runCommand([
        'run',
        '--pull=never',
        '--network=none',
        '--user',
        '0',
        '-d',
        '-v',
        mount,
        `${tekuSpec.execution.imageName}:${tekuSpec.execution.defaultImageTag}`,
        '--network=mainnet',
        '--data-path=/tmp/teku',
        '--p2p-enabled=false',
        '--ee-endpoint=http://127.0.0.1:8551',
        '--ee-jwt-secret-file=/kindnode-checkpoint/test-jwt',
        initial,
      ]);
      try {
        await vi.waitFor(
          async () => {
            const logs = await runCommand(['logs', '--tail', '100', id]);
            expect(logs).toMatch(/Loaded initial state at epoch [1-9]/u);
          },
          { timeout: 60_000, interval: 2000 },
        );
      } finally {
        await runCommand(['rm', '--force', '--ignore', id]);
      }
    } finally {
      await unlink(path.join(staged.directory, 'test-jwt'));
      await staged.discard();
      vi.mocked(app.getPath).mockReset();
    }
  },
  17 * 60_000,
);
