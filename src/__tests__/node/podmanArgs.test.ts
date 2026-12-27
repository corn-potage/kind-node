import { readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import gethSpec from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import lighthouseSpec from '../../common/NodeSpecs/lighthouse/lighthouse-v1.0.0.json';
import reth from '../../common/NodeSpecs/reth/reth-v1.0.0.json';
import teku from '../../common/NodeSpecs/teku/teku-v1.0.0.json';
import {
  appendValueToPrefix,
  formatCommandForDisplay,
  splitTrustedArgs,
  unwrapShellQuotes,
} from '../../common/commandArgs';
import type Node from '../../common/node';
import { type NodePackage, NodeStatus, createNode } from '../../common/node';
import { injectDefaultControllerConfig } from '../../common/node-spec-tool/injectDefaultControllerConfig';
import type { NodeSpecification } from '../../common/nodeSpec';
import { getPrivateNetworkForNode } from '../../main/containers/networkPolicy';
import { setNodeStartsBlocked } from '../../main/nodeOperations';
import { prepareTekuCheckpoint } from '../../main/podman/tekuCheckpoint';
import {
  createInitArgs,
  createRunArgs,
  createRunCommandForDisplay,
} from '../fixtures/containerArgs';

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(),
}));
vi.mock('node:readline', () => ({ createInterface: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../main/messenger.js', () => ({ CHANNELS: {}, send: vi.fn() }));
vi.mock('../../main/containerEvents', () => ({ onContainerEvent: vi.fn() }));
vi.mock('../../main/processExit', () => ({ killChildProcess: vi.fn() }));
vi.mock('../../main/podman/machine', () => ({ getKindNodeMachine: vi.fn() }));
vi.mock('../../main/containers/metricsPolling', () => ({
  initialize: vi.fn(),
}));
vi.mock('../../main/podman/podman-env-path', () => ({
  getPodmanEnvWithPath: vi.fn(),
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

const nodeFromSpec = (
  spec: unknown,
  dataDir: string,
  config: Record<string, string> = {},
): Node => {
  const node = createNode({
    id: 'node-1',
    spec: structuredClone(spec) as NodeSpecification,
    runtime: {
      dataDir,
      usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
    },
    initialConfigFromUser: config,
  });
  node.status = NodeStatus.stopped;
  return node;
};

const valueAfter = (args: string[], flag: string) =>
  args[args.indexOf(flag) + 1];

describe('trusted spec arguments', () => {
  it('passes extra client flags individually and keeps quoted strings and URL punctuation literal', () => {
    const node = nodeFromSpec(gethSpec, '/fixture', {
      cliInput:
        '--verbosity 4 --cache 2048 --identity "two words" --url https://example.test/?a=1&b=$value',
    });
    injectDefaultControllerConfig(node.spec);
    const args = createRunArgs(node);
    const index = args.indexOf('--verbosity');
    expect(index).toBeGreaterThan(0);
    expect(args.slice(index, index + 8)).toEqual([
      '--verbosity',
      '4',
      '--cache',
      '2048',
      '--identity',
      'two words',
      '--url',
      'https://example.test/?a=1&b=$value',
    ]);
  });

  it('rejects an unfinished quote in additional CLI flags without echoing input', () => {
    const node = nodeFromSpec(gethSpec, '/fixture', {
      cliInput: '--secret "unfinished',
    });
    injectDefaultControllerConfig(node.spec);
    expect(() => createRunArgs(node)).toThrow(
      /^Unclosed quote in node arguments\.$/,
    );
  });

  it('splits flags and keeps quoted values together', () => {
    expect(
      splitTrustedArgs(
        ' --data-path="/var/lib/besu" --name \'a b\' --x "say \\"hi\\""',
      ),
    ).toEqual([
      '--data-path=/var/lib/besu',
      '--name',
      'a b',
      '--x',
      'say "hi"',
    ]);
  });

  it.each(['--x $(id -u)', '--x `id`', 'a; rm -rf /', 'a | b', 'a > b'])(
    'refuses shell syntax: %s',
    (input) => {
      expect(() => splitTrustedArgs(input)).toThrow('shell syntax');
    },
  );

  it('joins or separates values by the prefix', () => {
    expect(appendValueToPrefix('--datadir ', '/a b')).toEqual([
      '--datadir',
      '/a b',
    ]);
    expect(appendValueToPrefix('--datadir=', '/a b')).toEqual([
      '--datadir=/a b',
    ]);
    expect(
      appendValueToPrefix('--rollup.config /root/.ethereum/', 'my file.json'),
    ).toEqual(['--rollup.config', '/root/.ethereum/my file.json']);
  });

  it('removes shell quoting kept in stored values', () => {
    expect(unwrapShellQuotes('"*"')).toBe('*');
    expect(unwrapShellQuotes('a"b')).toBe('a"b');
  });

  it('quotes a display command so it can be pasted into a shell', () => {
    expect(
      formatCommandForDisplay('podman', ['run', '-v', "/a b/it's:/data"]),
    ).toBe(`podman run -v '/a b/it'\\''s:/data'`);
  });

  it('every bundled spec builds its arguments', () => {
    const specsDir = path.join(__dirname, '../../common/NodeSpecs');
    const files = readdirSync(specsDir, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.json'));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const spec = JSON.parse(readFileSync(path.join(specsDir, file), 'utf8'));
      if (spec.execution?.executionTypes?.includes('nodePackage')) continue;
      if (!spec.execution?.imageName) continue;
      const node = nodeFromSpec(spec, '/storage/node');
      expect(() => createRunArgs(node), file).not.toThrow();
      if (spec.execution.input?.docker?.initNodeCommand) {
        expect(() => createInitArgs(node), file).not.toThrow();
      }
    }
  });
});

describe('podman run arguments', () => {
  const awkwardPath = `/Users/me/My Nodes/$HOME/"quoted"/\`id\``;

  it('passes a storage path with spaces and shell characters as one mount', () => {
    const args = createRunArgs(nodeFromSpec(gethSpec, awkwardPath));
    const mount = valueAfter(args, '-v');
    expect(mount.startsWith(`${awkwardPath}:/root/.ethereum`)).toBe(true);
    expect(args.filter((arg) => arg === '-v')).toHaveLength(1);
  });

  it('keeps user text as a single argument', () => {
    const endpoint = 'http://host.containers.internal:8551; touch /tmp/pwned';
    const args = createRunArgs(
      nodeFromSpec(lighthouseSpec, '/storage/lh', {
        executionEndpoint: endpoint,
      }),
    );
    expect(valueAfter(args, '--execution-endpoint')).toBe(endpoint);
  });

  it('splits select options from the bundled spec into flags', () => {
    const args = createRunArgs(nodeFromSpec(lighthouseSpec, '/storage/lh'));
    expect(args).toContain('--checkpoint-sync-url');
    expect(valueAfter(args, '--network')).toBe('mainnet');
  });

  it('turns the env input list into separate -e arguments', () => {
    const args = createRunArgs(
      nodeFromSpec(gethSpec, '/storage/geth', { envInput: 'A=1, B=two words' }),
    );
    expect(args).toEqual(
      expect.arrayContaining(['-e', 'A=1', '-e', 'B=two words']),
    );
  });

  it('shows the same command as a quoted string', () => {
    const node = nodeFromSpec(gethSpec, '/a b');
    expect(createRunCommandForDisplay(node)).toContain(`'/a b:/root/.ethereum`);
  });
});

describe('network exposure', () => {
  const packageOf = (execution: Node, consensus: Node) =>
    ({
      id: 'pkg-1',
      services: [
        { serviceId: 'executionClient', node: execution },
        { serviceId: 'consensusClient', node: consensus },
      ],
    }) as unknown as NodePackage;

  const ethereumPackage = () => {
    const geth = nodeFromSpec(gethSpec, '/storage/geth');
    geth.id = 'geth-node';
    const lighthouse = nodeFromSpec(lighthouseSpec, '/storage/lh', {
      executionEndpoint: 'http://host.containers.internal:8551',
    });
    lighthouse.id = 'lh-node';
    const nodePackage = packageOf(geth, lighthouse);
    const byId = (id: string) => [geth, lighthouse].find((n) => n.id === id);
    return {
      geth,
      lighthouse,
      gethNetwork: getPrivateNetworkForNode(geth, nodePackage, byId),
      lighthouseNetwork: getPrivateNetworkForNode(
        lighthouse,
        nodePackage,
        byId,
      ),
    };
  };

  const published = (args: string[]) =>
    args.flatMap((arg, i) => (args[i - 1] === '-p' ? [arg] : []));

  it('publishes peer ports publicly and RPC ports on this computer only', () => {
    const args = createRunArgs(nodeFromSpec(gethSpec, '/storage/geth'));
    expect(args).toContain('io.kindnode.network-policy=1');
    expect(published(args)).toEqual([
      '30303:30303/tcp',
      '30303:30303/udp',
      '127.0.0.1:8545:8545',
      '127.0.0.1:8546:8546',
      '127.0.0.1:8551:8551',
    ]);
  });

  it('joins a package private network and stops publishing the Engine API', () => {
    const { geth, gethNetwork } = ethereumPackage();
    expect(gethNetwork).toMatchObject({
      name: 'kindnode-pkg-1',
      role: 'execution',
    });
    const args = createRunArgs(geth, gethNetwork);
    expect(published(args)).not.toContain('127.0.0.1:8551:8551');
    expect(published(args)).toContain('30303:30303/tcp');
    expect(valueAfter(args, '--network')).toBe('kindnode-pkg-1');
    expect(valueAfter(args, '--network-alias')).toBe('execution');
    expect(valueAfter(args, '--authrpc.vhosts')).toBe(
      'localhost,host.containers.internal,execution',
    );
    // The stored config is unchanged.
    expect(geth.config.configValuesMap.authVirtualHosts).toBe(
      'localhost,host.containers.internal',
    );
  });

  it('points the consensus client at the execution client on that network', () => {
    const { lighthouse, lighthouseNetwork } = ethereumPackage();
    const args = createRunArgs(lighthouse, lighthouseNetwork);
    expect(valueAfter(args, '--network')).toBe('kindnode-pkg-1');
    expect(args).not.toContain('--network-alias');
    expect(valueAfter(args, '--execution-endpoint')).toBe(
      'http://execution:8551',
    );
    expect(published(args)).toContain('127.0.0.1:5052:5052');
  });

  it('keeps an execution endpoint the user pointed elsewhere', () => {
    const { lighthouse, lighthouseNetwork } = ethereumPackage();
    lighthouse.config.configValuesMap.executionEndpoint =
      'http://192.168.1.20:8551';
    const args = createRunArgs(lighthouse, lighthouseNetwork);
    expect(valueAfter(args, '--execution-endpoint')).toBe(
      'http://192.168.1.20:8551',
    );
  });

  it('adds the engine port when a stored endpoint has none', () => {
    const { lighthouse, lighthouseNetwork } = ethereumPackage();
    lighthouse.config.configValuesMap.executionEndpoint =
      '"http://host.containers.internal"';
    expect(
      valueAfter(
        createRunArgs(lighthouse, lighthouseNetwork),
        '--execution-endpoint',
      ),
    ).toBe('http://execution:8551');
  });
});

describe('every Ethereum client pair', () => {
  const specsDir = path.join(__dirname, '../../common/NodeSpecs');
  const loadSpec = (specId: string) => {
    const file = readdirSync(specsDir, { recursive: true })
      .map(String)
      .find((entry) => {
        if (!entry.endsWith('.json')) return false;
        const spec = JSON.parse(
          readFileSync(path.join(specsDir, entry), 'utf8'),
        );
        return spec.specId === specId;
      });
    if (!file) throw new Error(`No spec ${specId}`);
    return JSON.parse(readFileSync(path.join(specsDir, file), 'utf8'));
  };
  const services = (
    JSON.parse(
      readFileSync(
        path.join(specsDir, 'ethereum/ethereum-v1.0.0.json'),
        'utf8',
      ),
    ) as { execution: { services: { nodeOptions: string[] }[] } }
  ).execution.services;
  const pairs = services[0].nodeOptions.flatMap((execution) =>
    services[1].nodeOptions.map((consensus) => [execution, consensus]),
  );

  it.each(pairs)(
    '%s with %s uses the private network',
    (executionId, consensusId) => {
      const execution = nodeFromSpec(loadSpec(executionId), '/storage/el');
      execution.id = 'el';
      const consensus = nodeFromSpec(loadSpec(consensusId), '/storage/cl');
      consensus.id = 'cl';
      const nodePackage = {
        id: 'pkg',
        services: [
          { serviceId: 'executionClient', node: execution },
          { serviceId: 'consensusClient', node: consensus },
        ],
      } as unknown as NodePackage;
      const byId = (id: string) =>
        [execution, consensus].find((n) => n.id === id);
      const elArgs = createRunArgs(
        execution,
        getPrivateNetworkForNode(execution, nodePackage, byId),
      );
      const clArgs = createRunArgs(
        consensus,
        getPrivateNetworkForNode(consensus, nodePackage, byId),
      );
      const enginePort =
        execution.config.configValuesMap.enginePort ||
        execution.spec.configTranslation?.enginePort?.defaultValue;
      const elPublished = elArgs.filter((_, i) => elArgs[i - 1] === '-p');
      expect(elPublished.some((p) => p.endsWith(`:${enginePort}`))).toBe(false);
      for (const p of [
        ...elPublished,
        ...clArgs.filter((_, i) => clArgs[i - 1] === '-p'),
      ]) {
        // Anything that isn't a peer port is bound to 127.0.0.1.
        if (!p.startsWith('127.0.0.1:')) {
          expect(p, `${executionId}/${consensusId}`).toMatch(
            /^(\d+):\1(\/(tcp|udp))?$/,
          );
        }
      }
      expect(clArgs.join(' ')).toContain(`http://execution:${enginePort}`);
      expect(clArgs.join(' ')).not.toContain('host.containers.internal');
    },
  );
});

it('uses a custom checkpoint instead of the network fallback', () => {
  const args = createRunArgs(
    nodeFromSpec(lighthouseSpec, '/data/lh', {
      network: 'Mainnet',
      checkpointSyncUrl: 'https://example.test/custom',
    }),
  );
  expect(args.filter((arg) => arg === '--checkpoint-sync-url')).toHaveLength(1);
  expect(valueAfter(args, '--checkpoint-sync-url')).toBe(
    'https://example.test/custom',
  );
});

it.each(
  reth.configTranslation.network.uiControl.controlTranslations.map(
    ({ value }) => value,
  ),
)('Reth %s uses the mounted folder for its database', (network) => {
  const args = createRunArgs(nodeFromSpec(reth, '/data/reth', { network }));
  expect(valueAfter(args, '--chain')).toBe(network.toLowerCase());
  const target = reth.execution.input.docker.containerVolumePath;
  expect(valueAfter(args, '-v')).toContain(`:${target}`);
  expect(valueAfter(args, '--datadir')).toBe(target);
});

describe('checkpoint providers', () => {
  it.each(['teku', 'prysm', 'lighthouse', 'lodestar'])(
    '%s receives its EthStaker Mainnet arguments',
    (name) => {
      const spec = JSON.parse(
        readFileSync(
          path.join(
            __dirname,
            '../../common/NodeSpecs',
            name,
            `${name}-v1.0.0.json`,
          ),
          'utf8',
        ),
      );
      const endpoint = 'https://beaconstate.ethstaker.cc';
      const args = createRunArgs(nodeFromSpec(spec, '/storage/client'));
      const flag =
        name === 'lodestar' ? '--checkpointSyncUrl' : '--checkpoint-sync-url';
      const expected =
        name === 'lighthouse' || name === 'lodestar'
          ? [flag, endpoint]
          : [`${flag}=${endpoint}`];
      if (name === 'prysm')
        expected.push(`--genesis-beacon-api-url=${endpoint}`);
      expect(args).toEqual(expect.arrayContaining(expected));
      expect(args.filter((arg) => arg.includes('https://'))).toHaveLength(
        name === 'prysm' ? 2 : 1,
      );
      const custom = createRunArgs(
        nodeFromSpec(spec, '/storage/client', {
          checkpointSyncUrl: 'https://chosen.example',
        }),
      );
      expect(custom.filter((arg) => arg.includes('https://'))).toHaveLength(1);
      expect(custom.join(' ')).not.toContain(endpoint);
    },
  );

  it('passes Teku only the local finalized state once staged', () => {
    const node = nodeFromSpec(teku, '/data/teku');
    const args = createRunArgs(node, undefined, '/cache/temporary directory');
    expect(args).toContain(
      '--initial-state=/kindnode-checkpoint/finalized.ssz',
    );
    expect(args.join(' ')).not.toContain('--checkpoint-sync-url');
    expect(args.join(' ')).not.toContain('ignore-weak-subjectivity');
    expect(
      args.some((arg) =>
        arg.startsWith('/cache/temporary directory:/kindnode-checkpoint:ro'),
      ),
    ).toBe(true);
  });

  it('skips downloads for established databases and never fetches arbitrary user URLs on the host', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected request'));
    try {
      const node = nodeFromSpec(teku, '/storage/test');
      node.runtime.initialized = true;
      node.runtime.processIds = ['old'];
      const logs = vi.fn(async () => 'Loaded initial state at epoch 123');
      expect(
        await prepareTekuCheckpoint(node, createRunArgs(node), logs),
      ).toBeUndefined();
      node.runtime.initialized = false;
      node.config.configValuesMap.checkpointSyncUrl = 'https://chosen.example';
      expect(
        await prepareTekuCheckpoint(node, createRunArgs(node), logs),
      ).toBeUndefined();
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });

  it('retries Teku after a finalized-state timeout and rejects genesis, wrong networks and failed downloads', async () => {
    const cache = await mkdtemp(path.join(tmpdir(), 'checkpoint-test-'));
    vi.mocked(app.getPath).mockReturnValue(cache);
    const node = nodeFromSpec(teku, '/storage/teku');
    node.runtime.initialized = true;
    node.runtime.processIds = ['old'];
    const logs = vi.fn(
      async () =>
        'Empty storage. Initialization complete. Failed to load initial state from https://beaconstate.ethstaker.cc/eth/v2/debug/beacon/states/finalized. Loaded initial state at epoch 0.',
    );
    const load = () => prepareTekuCheckpoint(node, createRunArgs(node), logs);
    const state = Buffer.alloc(1024 * 1024);
    state.writeBigUInt64LE(1606824023n);
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(state, {
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
    );
    try {
      fetcher.mockResolvedValueOnce(
        new Response('no finality known', { status: 500 }),
      );
      await expect(load()).rejects.toThrow('HTTP 500');
      await expect(load()).rejects.toThrow('Expected a finalized beacon state');
      state.writeBigUInt64LE(123n, 40);
      state.writeBigUInt64LE(1655733600n);
      await expect(load()).rejects.toThrow('Expected a finalized beacon state');
      expect(await readdir(cache)).toEqual([]);
      state.writeBigUInt64LE(1606824023n);
      const checkpoint = await load();
      expect(
        readFileSync(path.join(checkpoint.directory, 'finalized.ssz')).equals(
          state,
        ),
      ).toBe(true);
      checkpoint.discardAfterStartup();
      setNodeStartsBlocked(true);
      await vi.waitFor(async () => expect(await readdir(cache)).toEqual([]));
      expect(
        fetcher.mock.calls.every(
          ([url]) =>
            url ===
            'https://beaconstate.ethstaker.cc/eth/v2/debug/beacon/states/finalized',
        ),
      ).toBe(true);
    } finally {
      setNodeStartsBlocked(false);
      fetcher.mockRestore();
      vi.mocked(app.getPath).mockReset();
      await rmdir(cache);
    }
  });
});
