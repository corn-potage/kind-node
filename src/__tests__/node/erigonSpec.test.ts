import { describe, expect, it } from 'vitest';
import erigonSpec from '../../common/NodeSpecs/erigon/erigon-v1.0.0.json';
import { createNode, getImageTag } from '../../common/node';
import { buildCliConfig } from '../../common/nodeConfig';
import {
  type NodeSpecification,
  isErigonNetworkUnsupported,
} from '../../common/nodeSpec';

const node = createNode({
  spec: erigonSpec as NodeSpecification,
  runtime: {
    dataDir: '/data/erigon',
    usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
  },
});

describe('Erigon image selection', () => {
  it.each([
    ['arm64', '2.59.3-arm64'],
    ['x64', '2.59.3-amd64'],
  ] as const)('uses the multi-architecture tag on %s', (arch, legacyTag) => {
    expect(getImageTag(node, arch)).toBe('v3.9.0');

    const legacyNode = {
      ...node,
      spec: {
        ...node.spec,
        execution: {
          ...erigonSpec.execution,
          imageName: 'docker.io/thorax/erigon',
          defaultImageTag: '2.59.3',
        },
      },
    } as typeof node;
    expect(getImageTag(legacyNode, arch)).toBe(legacyTag);
  });
});

it('translates the Erigon 3 pruning presets and accepts disabling HTTP', () => {
  const configTranslationMap = node.spec.configTranslation;
  expect(
    buildCliConfig({
      configValuesMap: { syncMode: 'full' },
      configTranslationMap,
    }),
  ).toBe('--prune.mode=full');
  expect(
    buildCliConfig({
      configValuesMap: { syncMode: 'archive', http: 'Disabled' },
      configTranslationMap,
    }),
  ).toBe('--prune.mode=archive --http.enabled=false');
});

it('rejects Holesky and accepts Sepolia on the current Erigon spec', () => {
  expect(isErigonNetworkUnsupported(node.spec, 'Holesky')).toBe(true);
  expect(isErigonNetworkUnsupported(node.spec, 'Sepolia')).toBe(false);
});
