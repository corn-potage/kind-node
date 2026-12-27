import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { buildCliConfig } from '../../common/nodeConfig';

const SPECS_DIR = path.join(__dirname, '../../common/NodeSpecs');
// Networks that were shut down and can no longer be synced.
const RETIRED = /holesky|goerli|ropsten|rinkeby|kiln|prater/i;

it('no bundled node spec offers a retired network', async () => {
  const offenders: string[] = [];
  for (const dir of await readdir(SPECS_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    for (const file of await readdir(path.join(SPECS_DIR, dir.name))) {
      if (!file.endsWith('.json')) continue;
      const text = await readFile(path.join(SPECS_DIR, dir.name, file), 'utf8');
      if (RETIRED.test(text)) offenders.push(`${dir.name}/${file}`);
    }
  }
  expect(offenders).toEqual([]);
});

const readSpec = async (name: string) =>
  JSON.parse(
    await readFile(path.join(SPECS_DIR, name, `${name}-v1.0.0.json`), 'utf8'),
  );

const networkConfigs = (spec: {
  configTranslation: {
    network: {
      uiControl: { controlTranslations: { value: string; config: string }[] };
    };
  };
}) =>
  Object.fromEntries(
    spec.configTranslation.network.uiControl.controlTranslations.map(
      ({ value, config }) => [value, config],
    ),
  );

it.each([
  'ethereum',
  'geth',
  'nethermind',
  'besu',
  'reth',
  'erigon',
  'lighthouse',
  'prysm',
  'teku',
  'nimbus',
  'lodestar',
])('%s offers Mainnet, Sepolia and Hoodi', async (name) => {
  expect(Object.keys(networkConfigs(await readSpec(name))).sort()).toEqual([
    'Hoodi',
    'Mainnet',
    'Sepolia',
  ]);
});

it.each(['lighthouse', 'prysm', 'teku', 'lodestar'])(
  '%s uses a checkpoint sync URL for the chosen network',
  async (name) => {
    const spec = await readSpec(name);
    const configs = networkConfigs(spec);
    for (const [network, config] of Object.entries(configs)) {
      const url = config.match(/https:\/\/\S+/)?.[0];
      expect(url, network).toBeDefined();
      for (const other of Object.keys(configs)) {
        if (other !== network && other !== 'Mainnet') {
          expect(url?.toLowerCase(), network).not.toContain(
            other.toLowerCase(),
          );
        }
      }
      if (network !== 'Mainnet') {
        expect(url?.toLowerCase(), network).toContain(network.toLowerCase());
      }
    }
    // No fixed URL that would apply to every network.
    expect(
      spec.configTranslation.checkpointSyncUrl.defaultValue,
    ).toBeUndefined();
    expect(
      spec.execution.input?.defaultConfig?.checkpointSyncUrl,
    ).toBeUndefined();
  },
);

it.each(['teku', 'prysm', 'lighthouse', 'lodestar'])(
  '%s emits only the explicit checkpoint when set',
  async (name) => {
    const spec = await readSpec(name);
    const build = (checkpointSyncUrl: string) =>
      buildCliConfig({
        configTranslationMap: spec.configTranslation,
        configValuesMap: { network: 'Sepolia', checkpointSyncUrl },
      });
    expect(build('')).toContain('https://');
    const custom = build('https://chosen.example');
    expect(custom).toContain('sepolia');
    expect(custom.match(/https:\/\/\S+/gu)).toEqual(['https://chosen.example']);
  },
);
