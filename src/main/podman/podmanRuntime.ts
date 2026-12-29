import { type SpawnOptions, spawn } from 'node:child_process';
import * as readline from 'node:readline';
import {
  assertContainerReference,
  formatCommandForDisplay,
} from '../../common/commandArgs';
import type {
  ContainerListing,
  ContainerRuntime,
  ContainerUsage,
  ImageIdentity,
  NetworkListing,
  Subscription,
} from '../containers/runtime';
import { STOP_GRACE_SECONDS } from '../containers/shutdown';
import logger from '../logger';
import { killChildProcess } from '../processExit';
import { isPodmanInstalled, isPodmanRunning, runCommand } from './podman';
import { getPodmanCli } from './podman-desktop/podman-cli';
import { getPodmanEnvWithPath } from './podman-env-path';
import {
  parseContainerDetails,
  stringRecord,
  toPodmanRunArgs,
} from './podmanArgs';
import { onStartUp } from './start';

const parseListing = (output: string): ContainerListing[] => {
  if (!output) return [];
  return output.split('\n').map((line) => {
    const [id, names] = line.trim().split(/\s+/);
    if (!/^[a-f0-9]{64}$/.test(id) || !names) {
      throw new Error('Could not read Podman’s container list.');
    }
    return { id, names: names.split(',') };
  });
};

const parseUsage = (output: string): ContainerUsage[] => {
  const rows: unknown = JSON.parse(output || '[]');
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => ({
    id: String(row?.id ?? ''),
    name: String(row?.name ?? ''),
    cpuPercent: Number.parseFloat(row?.cpu_percent),
    memoryPercent: Number.parseFloat(row?.mem_percent),
  }));
};

const spawnPodman = (args: string[]) => {
  const options: SpawnOptions = {
    stdio: [null, 'pipe', 'pipe'],
    detached: false,
    shell: false,
    env: getPodmanEnvWithPath(),
  };
  return spawn(getPodmanCli(), args, options);
};

const followLines = (
  args: string[],
  onLine: (line: string) => void,
  label: string,
): Subscription => {
  const child = spawnPodman(args);
  const readers = [child.stdout, child.stderr]
    .filter((stream) => stream)
    .map((input) => {
      const reader = readline.createInterface({ input });
      reader.on('line', onLine);
      return reader;
    });
  child.on('error', (error) => logger.error(`${label}::error:: `, error));
  child.on('close', (code) => {
    for (const reader of readers) reader.close();
    if (code) logger.error(`${label}::close:: with exit code ${code}`);
  });
  return { stop: () => killChildProcess(child) };
};

export const podmanRuntime: ContainerRuntime = {
  displayName: 'Podman',

  prepare: async () => {
    try {
      await onStartUp();
      return await isPodmanRunning();
    } catch (error) {
      logger.error(error);
      logger.info('Unable to start Podman. Podman may not be installed.');
      return false;
    }
  },
  isInstalled: isPodmanInstalled,
  isReady: isPodmanRunning,

  // The inspected local image must still exist. Never resolve a missing ID
  // against a registry or pull a replacement between init and start.
  run: (spec) => runCommand(toPodmanRunArgs(spec, true)),
  formatRunCommand: (spec) =>
    formatCommandForDisplay('podman', toPodmanRunArgs(spec)),
  stop: async (reference, { ignoreMissing = false } = {}) => {
    await runCommand([
      'stop',
      '--time',
      String(STOP_GRACE_SECONDS),
      ...(ignoreMissing ? ['--ignore'] : []),
      assertContainerReference(reference),
    ]);
  },
  remove: async (reference, { ignoreMissing = false } = {}) => {
    // Without --force, Podman refuses to remove a running container.
    await runCommand([
      'container',
      'rm',
      ...(ignoreMissing ? ['--ignore'] : []),
      assertContainerReference(reference),
    ]);
  },
  inspect: async (reference) =>
    parseContainerDetails(
      JSON.parse(
        await runCommand([
          'container',
          'inspect',
          '--format',
          '{{json .}}',
          assertContainerReference(reference),
        ]),
      ),
    ),
  list: async () =>
    parseListing(
      await runCommand([
        'ps',
        '--all',
        '--no-trunc',
        '--format',
        '{{.ID}} {{.Names}}',
      ]),
    ),
  usage: async () =>
    parseUsage(
      await runCommand([
        'stats',
        '--all',
        '--no-stream',
        '--no-trunc',
        '--format',
        'json',
      ]),
    ),

  imageExists: async (reference) => {
    try {
      await runCommand(['image', 'exists', reference]);
      return true;
    } catch {
      return false;
    }
  },
  pullImage: async (reference) => {
    await runCommand(['pull', reference]);
  },
  inspectImage: async (reference): Promise<ImageIdentity> => {
    const raw: unknown = JSON.parse(
      await runCommand([
        'image',
        'inspect',
        '--format',
        '{{json .}}',
        reference,
      ]),
    );
    const value = (Array.isArray(raw) ? raw[0] : raw) as Record<string, any>;
    if (typeof value?.Id !== 'string' || !value.Id) {
      throw new Error(`Podman did not report the image ID for ${reference}.`);
    }
    return {
      id: value.Id,
      digests: Array.isArray(value.RepoDigests)
        ? value.RepoDigests.filter(
            (digest: unknown): digest is string => typeof digest === 'string',
          )
        : [],
      labels: stringRecord(value.Labels ?? value.Config?.Labels),
    };
  },
  tagImage: async (id, reference) => {
    await runCommand(['tag', id, reference]);
  },
  untagImage: async (reference) => {
    await runCommand(['untag', reference]);
  },

  listNetworks: async (): Promise<NetworkListing[]> => {
    const result: unknown = JSON.parse(
      await runCommand(['network', 'ls', '--format', 'json']),
    );
    if (!Array.isArray(result)) {
      throw new Error('Could not read Podman’s networks.');
    }
    return result.map((network) => ({
      id: typeof network?.id === 'string' ? network.id : '',
      name: typeof network?.name === 'string' ? network.name : '',
      labels: stringRecord(network?.labels),
    }));
  },
  createNetwork: async (name, labels) => {
    await runCommand([
      'network',
      'create',
      ...Object.entries(labels).flatMap(([key, value]) => [
        '--label',
        `${key}=${value}`,
      ]),
      name,
    ]);
  },
  removeNetwork: async (id) => {
    await runCommand(['network', 'rm', id]);
  },

  watchEvents: (onEvent, { onOpen, onClose }) => {
    const child = spawnPodman(['events', '--format', '{{json .}}']);
    if (!child.stdout) {
      throw new Error('Podman watch events stdout stream is undefined.');
    }
    const reader = readline.createInterface({ input: child.stdout });
    reader.on('line', (line: string) => {
      try {
        const event = JSON.parse(line);
        if (event.Type !== 'container') return;
        // A die without a stop or kill is a crash; containerEvents decides.
        if (event.Status === 'died') onEvent({ id: event.ID, status: 'died' });
        else if (event.Status === 'start')
          onEvent({ id: event.ID, status: 'start' });
      } catch (error) {
        logger.error(`Error parsing podman event log ${line}`, error);
      }
    });
    child.stderr?.on('data', (data) => {
      logger.error('podmanWatchProcess::stderr::error:: ', data);
    });
    child.on('error', (error) => {
      logger.error('podmanWatchProcess::on::error:: ', error);
    });
    if (onOpen) child.once('spawn', onOpen);
    child.on('close', (code) => {
      reader.close();
      logger.info(`podmanWatchProcess::close:: ${code}`);
      onClose(code);
    });
    return { stop: () => killChildProcess(child) };
  },
  recentLogs: (reference, lines) =>
    runCommand([
      'logs',
      '--tail',
      String(lines),
      assertContainerReference(reference),
    ]),
  followLogs: (reference, onLine) =>
    followLines(
      [
        'logs',
        '--follow',
        '--timestamps',
        '--tail',
        '100',
        assertContainerReference(reference),
      ],
      onLine,
      'podman.logs',
    ),
};
