import { describe, expect, it } from 'vitest';
import {
  type ConfigTranslationMap,
  buildCliConfig,
  buildEnvInput,
} from '../../common/nodeConfig.js';

const configTranslationMap = {
  plexClaimCode: {
    displayName: 'Plex claim code',
    cliConfigPrefix: 'PLEX_CLAIM=',
    uiControl: { type: 'text' },
    isEnvVariable: true,
    addNodeFlow: 'required',
    defaultValue: '',
  },
  httpPortEnv: {
    displayName: 'HTTP port',
    cliConfigPrefix: 'HTTP_PORT=',
    uiControl: { type: 'text' },
    isEnvVariable: true,
  },
  httpPort: {
    displayName: 'HTTP port',
    cliConfigPrefix: '--http-port=',
    uiControl: { type: 'text' },
  },
  network: {
    displayName: 'Network',
    defaultValue: 'Mainnet',
    hideFromUserAfterStart: true,
    uiControl: {
      type: 'select/single',
      controlTranslations: [
        { value: 'Mainnet', config: '--mainnet' },
        { value: 'Holesky', config: '--holesky' },
        { value: 'Sepolia', config: '--sepolia' },
      ],
    },
  },
  dataDir: {
    displayName: 'Data directory',
    cliConfigPrefix: '--datadir=',
    uiControl: { type: 'filePath' },
  },
} satisfies ConfigTranslationMap;

describe('buildCliConfig', () => {
  it('builds one environment variable argument', () => {
    const cliConfig = buildCliConfig({
      configValuesMap: { plexClaimCode: 'claim123' },
      configTranslationMap,
      isBuildingEnvInput: true,
    });

    expect(cliConfig).toEqual('-e PLEX_CLAIM=claim123');
  });

  it('builds multiple environment variable arguments', () => {
    const cliConfig = buildCliConfig({
      configValuesMap: { plexClaimCode: 'claim123', httpPortEnv: '8080' },
      configTranslationMap,
      isBuildingEnvInput: true,
    });

    expect(cliConfig).toEqual('-e PLEX_CLAIM=claim123 -e HTTP_PORT=8080');
  });

  it('builds one CLI argument', () => {
    const cliConfig = buildCliConfig({
      configValuesMap: { httpPort: '8080' },
      configTranslationMap,
    });

    expect(cliConfig).toEqual('--http-port=8080');
  });

  it('builds multiple CLI arguments and skips environment variables', () => {
    const cliConfig = buildCliConfig({
      configValuesMap: {
        httpPort: '8080',
        network: 'Mainnet',
        plexClaimCode: 'claimIgnoreMe',
      },
      configTranslationMap,
    });

    expect(cliConfig).toEqual('--http-port=8080 --mainnet');
  });

  it('skips a CLI setting when there are no environment variables', () => {
    const cliConfig = buildCliConfig({
      configValuesMap: { httpPort: '8080' },
      configTranslationMap,
      isBuildingEnvInput: true,
    });

    expect(cliConfig).toEqual('');
  });

  it('keeps environment variables and skips CLI settings in environment mode', () => {
    const cliConfig = buildCliConfig({
      configValuesMap: { httpPort: '8080', plexClaimCode: 'claim123' },
      configTranslationMap,
      isBuildingEnvInput: true,
    });

    expect(cliConfig).toEqual('-e PLEX_CLAIM=claim123');
  });

  it('excludes the data directory when it is supplied separately as a volume', () => {
    const cliConfig = buildCliConfig({
      configValuesMap: {
        dataDir: '/tmp/node data',
        httpPort: '8080',
      },
      configTranslationMap,
      excludeConfigKeys: ['dataDir'],
    });

    expect(cliConfig).toEqual('--http-port=8080');
  });
});

describe('buildEnvInput', () => {
  it('builds two user-supplied environment variable arguments', () => {
    const cliConfig = buildEnvInput('ETHPORTPORT=123456789,BASEPORT=987');

    expect(cliConfig).toEqual('-e ETHPORTPORT=123456789 -e BASEPORT=987');
  });
});
