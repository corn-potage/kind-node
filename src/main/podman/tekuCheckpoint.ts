import { createWriteStream } from 'node:fs';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app } from 'electron';
import teku from '../../common/NodeSpecs/teku/teku-v1.0.0.json';
import { assertContainerReference } from '../../common/commandArgs';
import type Node from '../../common/node';
import type { DockerExecution } from '../../common/nodeSpec';
import { networks } from '../health/rpc';
import { subscribeRuntime } from '../health/runtime';
import logger from '../logger';
import { startupSignal } from '../nodeOperations';

const maxBytes = 1024 * 1024 * 1024;
const stateName = 'finalized.ssz';
export const initialStateArg = `--initial-state=/kindnode-checkpoint/${stateName}`;

// Teku gives URL downloads two minutes and can then fall back to genesis.
// Stage the finalized SSZ instead. Only the bundled network endpoint may
// be fetched by the host. Custom providers stay inside the container.
export const prepareTekuCheckpoint = async (
  node: Node,
  args: string[],
  run: (args: string[]) => Promise<string>,
) => {
  if (
    node.spec.specId !== teku.specId ||
    (node.spec.execution as DockerExecution).imageName !==
      teku.execution.imageName
  )
    return;
  const network = node.config.configValuesMap.network;
  const preset =
    teku.configTranslation.network.uiControl.controlTranslations.find(
      (option) => option.value === network,
    );
  const endpoint = preset?.config.split('--checkpoint-sync-url=')[1];
  const genesis = networks.get(network)?.genesis;
  if (
    !endpoint ||
    !genesis ||
    !args.includes(`--checkpoint-sync-url=${endpoint}`) ||
    args.filter((arg) =>
      /^--(?:initial-state|checkpoint-sync-url)(?:=|$)/u.test(arg),
    ).length !== 1
  )
    return;

  const id = node.runtime.processIds?.[0];
  if (node.runtime.initialized || id) {
    // KindNode records initialization when the container launches, before
    // Teku has loaded its state. Retry the specific failed bootstrap too.
    if (!id) return;
    const logs = await run([
      'logs',
      '--tail',
      '150',
      assertContainerReference(id),
    ]).catch(() => '');
    // The later weak subjectivity error is on stderr. Podman returns
    // only stdout here, which carries the storage and download messages.
    if (
      !logs.includes('Empty storage.') ||
      !logs.includes('Failed to load initial state')
    )
      return;
  }

  const directory = await mkdtemp(
    path.join(app.getPath('userData'), 'teku-checkpoint-'),
  );
  const file = path.join(directory, stateName);
  const discard = async () => {
    await unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT')
        logger.warn('Could not remove temporary Teku checkpoint', error);
    });
    await rmdir(directory).catch((error) =>
      logger.warn('Could not remove checkpoint directory', error),
    );
  };
  const startup = startupSignal();
  const signal = AbortSignal.any([startup, AbortSignal.timeout(15 * 60_000)]);
  try {
    const response = await fetch(
      `${endpoint}/eth/v2/debug/beacon/states/finalized`,
      {
        headers: { Accept: 'application/octet-stream' },
        redirect: 'error',
        signal,
      },
    );
    if (
      response.status !== 200 ||
      !response.body ||
      response.headers.get('content-type')?.split(';')[0] !==
        'application/octet-stream'
    ) {
      await response.body?.cancel();
      throw new Error(
        `Unexpected checkpoint response (HTTP ${response.status}).`,
      );
    }
    // BeaconState begins with genesis_time, genesis_validators_root and
    // slot. Reject a wrong network or genesis before invoking Teku. Teku
    // still decodes the full state and enforces weak subjectivity.
    const header = Buffer.alloc(48);
    let bytes = 0;
    const check = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        if (bytes < header.length) chunk.copy(header, bytes);
        bytes += chunk.length;
        if (bytes > maxBytes)
          return callback(new Error('Checkpoint exceeds 1 GiB.'));
        callback(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(
        response.body as import('node:stream/web').ReadableStream,
      ),
      check,
      createWriteStream(file, { flags: 'wx', mode: 0o600 }),
      { signal },
    );
    if (
      bytes < 1024 * 1024 ||
      header.readBigUInt64LE(0) !== BigInt(genesis) ||
      header.readBigUInt64LE(40) === 0n
    )
      throw new Error(
        'Expected a finalized beacon state for the selected network.',
      );
  } catch (error) {
    await discard();
    throw new Error(
      `Could not download the finalized Teku checkpoint from ${endpoint}. Retry starting the node. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return {
    directory,
    discard,
    // Detached containers read the file after podman run returns.
    discardAfterStartup() {
      const finish = () => {
        clearTimeout(timer);
        off();
        startup.removeEventListener('abort', finish);
        void discard();
      };
      const timer = setTimeout(finish, 10 * 60_000);
      timer.unref();
      const off = subscribeRuntime((change) => {
        if (change.kind === 'health' && change.value?.clients[node.id]?.reading)
          finish();
      });
      if (startup.aborted) finish();
      else startup.addEventListener('abort', finish, { once: true });
    },
  };
};
