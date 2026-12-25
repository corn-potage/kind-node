import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import gethSpec from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import lighthouseSpec from '../../common/NodeSpecs/lighthouse/lighthouse-v1.0.0.json';
import {
  appendValueToPrefix,
  formatCommandForDisplay,
  splitTrustedArgs,
  unwrapShellQuotes,
} from '../../common/commandArgs';
import type Node from '../../common/node';
import { NodeStatus, createNode } from '../../common/node';
import type { NodeSpecification } from '../../common/nodeSpec';
import {
  createInitArgs,
  createRunArgs,
  createRunCommandForDisplay,
} from '../../main/podman/podman';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:readline', () => ({ createInterface: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../main/messenger.js', () => ({ CHANNELS: {}, send: vi.fn() }));
vi.mock('../../main/containerEvents', () => ({ onContainerEvent: vi.fn() }));
vi.mock('../../main/processExit', () => ({ killChildProcess: vi.fn() }));
vi.mock('../../main/podman/machine', () => ({ getKindNodeMachine: vi.fn() }));
vi.mock('../../main/podman/metricsPolling', () => ({ initialize: vi.fn() }));
vi.mock('../../main/podman/podman-env-path', () => ({
  getPodmanEnvWithPath: vi.fn(),
}));
vi.mock('../../main/podman/start', () => ({
  default: vi.fn(),
  onStartUp: vi.fn(),
}));
vi.mock('../../main/ports', () => ({ assignPortsToNode: vi.fn() }));
vi.mock('../../main/state/nodes', () => ({ updateNode: vi.fn() }));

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
