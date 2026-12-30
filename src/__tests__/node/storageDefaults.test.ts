import { describe, expect, it } from 'vitest';
import besuSpec from '../../common/NodeSpecs/besu/besu-v1.0.0.json';
import erigonSpec from '../../common/NodeSpecs/erigon/erigon-v1.0.0.json';
import gethSpec from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import lighthouseSpec from '../../common/NodeSpecs/lighthouse/lighthouse-v1.0.0.json';
import lodestarSpec from '../../common/NodeSpecs/lodestar/lodestar-v1.0.0.json';
import nethermindSpec from '../../common/NodeSpecs/nethermind/nethermind-v1.0.0.json';
import nimbusSpec from '../../common/NodeSpecs/nimbus/nimbus-v1.0.0.json';
import prysmSpec from '../../common/NodeSpecs/prysm/prysm-v1.0.0.json';
import rethSpec from '../../common/NodeSpecs/reth/reth-v1.0.0.json';
import tekuSpec from '../../common/NodeSpecs/teku/teku-v1.0.0.json';
import {
  type NodeRuntime,
  createNode,
  getSpecDefaultConfig,
  getSyncModeDependentConfigKeys,
} from '../../common/node';
import type { ConfigValuesMap } from '../../common/nodeConfig';
import type { NodeSpecification } from '../../common/nodeSpec';
import { buildRunSpec } from '../../main/containers/containerSpec';

const makeRuntime = (dataDir = '/data/node'): NodeRuntime => ({
  dataDir,
  usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
});

const commandFor = (
  spec: NodeSpecification,
  initialConfigFromUser?: ConfigValuesMap,
) => {
  const node = createNode({
    spec,
    runtime: makeRuntime(`/data/${spec.specId}`),
    initialConfigFromUser,
  });
  return buildRunSpec(node, undefined).command;
};

describe('Nethermind low-disk defaults', () => {
  const spec = nethermindSpec as NodeSpecification;

  it('emits the requested snap-sync flags by default', () => {
    const command = commandFor(spec);
    expect(command).toContain('--Sync.SnapSync=true');
    expect(command).toContain('--FlatDb.Enabled=true');
    expect(command).toContain('--FlatDb.HistoryEnabled=false');
    expect(command).toContain('--History.Pruning=Rolling');
  });

  it('does not apply FlatDb or History.Pruning defaults to archive or fast sync', () => {
    for (const syncMode of ['archive', 'fast']) {
      const command = commandFor(spec, { syncMode });
      expect(command.some((arg) => arg.startsWith('--FlatDb.'))).toBe(false);
      expect(command.some((arg) => arg.startsWith('--History.Pruning'))).toBe(
        false,
      );
    }
  });

  it('lets advanced users override snap-sync storage defaults', () => {
    const command = commandFor(spec, {
      syncMode: 'snap',
      flatDbEnabled: 'Disabled',
      flatDbHistoryEnabled: 'Enabled',
      historyPruning: 'Disabled',
    });
    expect(command).toContain('--Sync.SnapSync=true');
    expect(command).toContain('--FlatDb.Enabled=false');
    expect(command).toContain('--FlatDb.HistoryEnabled=true');
    expect(command).toContain('--History.Pruning=Disabled');
  });

  it('ignores undefined draft overrides when creating a node', () => {
    const command = commandFor(spec, {
      syncMode: 'snap',
      historyPruning: undefined,
    });
    expect(command).toContain('--History.Pruning=Rolling');
  });

  it('lists sync-mode-dependent keys', () => {
    expect(getSyncModeDependentConfigKeys(spec).sort()).toEqual([
      'flatDbEnabled',
      'flatDbHistoryEnabled',
      'historyPruning',
    ]);
  });
});

describe('Geth low-disk defaults', () => {
  const spec = gethSpec as NodeSpecification;

  it('enables postmerge history retention for snap sync on Mainnet and Sepolia', () => {
    for (const network of ['Mainnet', 'Sepolia']) {
      const command = commandFor(spec, { network });
      expect(command).toContain('--syncmode');
      expect(command).toContain('snap');
      expect(command).toContain('--history.chain=postmerge');
    }
  });

  it('omits postmerge history retention on Hoodi but respects explicit postprague', () => {
    const hoodiDefault = commandFor(spec, { network: 'Hoodi' });
    expect(hoodiDefault.some((arg) => arg.startsWith('--history.chain'))).toBe(
      false,
    );

    const hoodiExplicit = commandFor(spec, {
      network: 'Hoodi',
      historyChain: 'postprague',
    });
    expect(hoodiExplicit).toContain('--history.chain=postprague');
  });

  it('omits history.chain default on full and archive sync', () => {
    for (const syncMode of ['full', 'archive']) {
      const command = commandFor(spec, { syncMode });
      expect(command.some((arg) => arg.startsWith('--history.chain'))).toBe(
        false,
      );
    }
  });

  it('emits transaction and log index history only when set', () => {
    const defaults = commandFor(spec);
    expect(defaults).not.toContain('--history.transactions');
    expect(defaults).not.toContain('--history.logs');

    const custom = commandFor(spec, {
      historyTransactions: '100000',
      historyLogs: '200000',
    });
    expect(custom).toContain('--history.transactions');
    expect(custom).toContain('100000');
    expect(custom).toContain('--history.logs');
    expect(custom).toContain('200000');
  });
});

describe('Besu low-disk defaults', () => {
  const spec = besuSpec as NodeSpecification;

  it('uses GA SNAP/CHECKPOINT with Bonsai and limited trie logs', () => {
    for (const [syncMode, flag] of [
      ['snap', '--sync-mode=SNAP'],
      ['checkpoint', '--sync-mode=CHECKPOINT'],
    ] as const) {
      const command = commandFor(spec, { syncMode });
      expect(command).toContain(flag);
      expect(command).toContain('--data-storage-format=BONSAI');
      expect(command).toContain('--bonsai-limit-trie-logs-enabled=true');
    }
  });

  it('omits Bonsai and trie-log limiting on full sync', () => {
    const command = commandFor(spec, { syncMode: 'full' });
    expect(command).toContain('--sync-mode=FULL');
    expect(
      command.some((arg) => arg.startsWith('--bonsai-limit-trie-logs-enabled')),
    ).toBe(false);
    expect(command.some((arg) => arg.startsWith('--data-storage-format'))).toBe(
      false,
    );
  });
});

describe('Reth low-disk defaults', () => {
  const spec = rethSpec as NodeSpecification;

  it('enables rolling bodies and receipts pruning for full mode', () => {
    const command = commandFor(spec);
    expect(command).toContain('--full');
    expect(command).toContain('--prune.bodies.distance');
    expect(command).toContain('--prune.receipts.distance');
    expect(command).toContain('1056768');
  });

  it('supports minimal mode without rolling flags and archive without pruning flags', () => {
    const minimal = commandFor(spec, { syncMode: 'minimal' });
    expect(minimal).toContain('--minimal');
    expect(minimal).not.toContain('--prune.bodies.distance');
    expect(minimal).not.toContain('--prune.receipts.distance');

    const archive = commandFor(spec, { syncMode: 'archive' });
    expect(archive).not.toContain('--full');
    expect(archive).not.toContain('--minimal');
    expect(archive.some((arg) => arg.startsWith('--prune.'))).toBe(false);
  });
});

describe('Erigon low-disk defaults', () => {
  const spec = erigonSpec as NodeSpecification;

  it('disables persisted receipt cache on full and minimal modes', () => {
    for (const syncMode of ['full', 'minimal']) {
      const command = commandFor(spec, { syncMode });
      expect(command).toContain(`--prune.mode=${syncMode}`);
      expect(command).toContain('--prune.include-receipts=false');
    }
  });

  it('omits prune.include-receipts=false on archive and blocks modes', () => {
    for (const syncMode of ['archive', 'blocks']) {
      const command = commandFor(spec, { syncMode });
      expect(command).toContain(`--prune.mode=${syncMode}`);
      expect(
        command.some((arg) => arg.startsWith('--prune.include-receipts')),
      ).toBe(false);
    }
  });
});

describe('Consensus client low-disk defaults', () => {
  it('enables low-disk defaults and supports advanced overrides', () => {
    expect(commandFor(prysmSpec as NodeSpecification)).toContain(
      '--beacon-db-pruning',
    );
    expect(
      commandFor(prysmSpec as NodeSpecification, {
        beaconDbPruning: 'Disabled',
      }),
    ).not.toContain('--beacon-db-pruning');

    expect(commandFor(tekuSpec as NodeSpecification)).toContain(
      '--data-storage-mode=MINIMAL',
    );
    expect(
      commandFor(tekuSpec as NodeSpecification, { dataStorageMode: 'archive' }),
    ).toContain('--data-storage-mode=ARCHIVE');

    expect(commandFor(nimbusSpec as NodeSpecification)).toContain(
      '--history=prune',
    );
    expect(
      commandFor(nimbusSpec as NodeSpecification, { historyMode: 'archive' }),
    ).toContain('--history=archive');

    expect(commandFor(lodestarSpec as NodeSpecification)).toContain(
      '--chain.pruneHistory=true',
    );
    expect(
      commandFor(lodestarSpec as NodeSpecification, {
        pruneHistory: 'Disabled',
      }),
    ).toContain('--chain.pruneHistory=false');

    const lighthouseDefault = commandFor(lighthouseSpec as NodeSpecification);
    expect(lighthouseDefault).toContain('--prune-blobs');
    expect(lighthouseDefault).toContain('--prune-payloads');
    const lhBlobsIdx = lighthouseDefault.indexOf('--prune-blobs');
    expect(lighthouseDefault[lhBlobsIdx + 1]).toBe('true');
    const lhPayloadsIdx = lighthouseDefault.indexOf('--prune-payloads');
    expect(lighthouseDefault[lhPayloadsIdx + 1]).toBe('true');

    const lighthouseDisabled = commandFor(lighthouseSpec as NodeSpecification, {
      pruneBlobs: 'Disabled',
      prunePayloads: 'Disabled',
    });
    expect(
      lighthouseDisabled[lighthouseDisabled.indexOf('--prune-blobs') + 1],
    ).toBe('false');
    expect(
      lighthouseDisabled[lighthouseDisabled.indexOf('--prune-payloads') + 1],
    ).toBe('false');
  });
});

describe('getSpecDefaultConfig and bundled spec invariants', () => {
  const allSpecs = [
    nethermindSpec,
    gethSpec,
    besuSpec,
    rethSpec,
    erigonSpec,
    prysmSpec,
    tekuSpec,
    nimbusSpec,
    lodestarSpec,
    lighthouseSpec,
  ] as NodeSpecification[];

  it('never pairs an empty select/single config with a non-empty cliConfigPrefix', () => {
    for (const spec of allSpecs) {
      for (const [key, translation] of Object.entries(
        spec.configTranslation ?? {},
      )) {
        if (translation.uiControl.type !== 'select/single') continue;
        const hasPrefix = Array.isArray(translation.cliConfigPrefix)
          ? translation.cliConfigPrefix.some(Boolean)
          : Boolean(translation.cliConfigPrefix);
        if (!hasPrefix) continue;
        for (const option of translation.uiControl.controlTranslations) {
          expect(
            option.config,
            `${spec.specId}.${key} option "${option.value}"`,
          ).not.toBe('');
        }
      }
    }
  });

  it('keeps defaultConfigBySyncMode keys defined in configTranslation and returns clean defaults', () => {
    for (const spec of allSpecs) {
      const defaults = getSpecDefaultConfig(spec);
      expect(defaults).toBeTypeOf('object');
      for (const key of getSyncModeDependentConfigKeys(spec)) {
        expect(
          spec.configTranslation?.[key],
          `${spec.specId}.${key}`,
        ).toBeDefined();
      }
    }
  });
});
