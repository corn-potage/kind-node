import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { IpcMainInvokeEvent } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ethereumSpec from '../../common/NodeSpecs/ethereum/ethereum-v1.0.0.json';
import gethSpec from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import lighthouseSpec from '../../common/NodeSpecs/lighthouse/lighthouse-v1.0.0.json';
import {
  asConfigValues,
  asId,
  assertTrustedSender,
  isTrustedRendererUrl,
  setTrustedRenderer,
} from '../../main/ipcValidation';
import {
  resolveAddNodePackageRequest,
  resolveNodeSpec,
} from '../../main/trustedSpecs';

vi.mock('../../main/state/nodeLibrary', () => ({
  getNodeLibrary: () => ({
    geth: gethSpec,
    'lighthouse-beacon': lighthouseSpec,
  }),
  getNodePackageLibrary: () => ({ ethereum: ethereumSpec }),
}));

const indexHtml = path.resolve('/app/.vite/renderer/main_window/index.html');
const indexUrl = pathToFileURL(indexHtml).href;

const eventFrom = (url: string, parent: unknown = null) =>
  ({ senderFrame: { url, parent } }) as unknown as IpcMainInvokeEvent;

describe('IPC senders', () => {
  beforeEach(() => setTrustedRenderer({ indexHtmlPath: indexHtml }));

  it('accepts the app page, with or without a screen query', () => {
    expect(isTrustedRendererUrl(indexUrl)).toBe(true);
    expect(isTrustedRendererUrl(`${indexUrl}?tray#x`)).toBe(true);
    expect(() => assertTrustedSender(eventFrom(indexUrl))).not.toThrow();
  });

  it.each([
    'https://example.com/',
    'http://localhost:5173/',
    pathToFileURL('/tmp/evil.html').href,
    'file://remote-host/app/.vite/renderer/main_window/index.html',
    'not a url',
  ])('refuses %s', (url) => {
    expect(isTrustedRendererUrl(url)).toBe(false);
    expect(() => assertTrustedSender(eventFrom(url))).toThrow('unknown sender');
  });

  it('refuses iframes and destroyed frames', () => {
    expect(() => assertTrustedSender(eventFrom(indexUrl, {}))).toThrow();
    expect(() =>
      assertTrustedSender({
        senderFrame: null,
      } as unknown as IpcMainInvokeEvent),
    ).toThrow();
  });

  it('accepts only the dev server origin in development', () => {
    setTrustedRenderer({ devServerUrl: 'http://localhost:5173' });
    expect(isTrustedRendererUrl('http://localhost:5173/index.html')).toBe(true);
    expect(isTrustedRendererUrl('http://localhost:5174/')).toBe(false);
    expect(isTrustedRendererUrl(indexUrl)).toBe(false);
  });
});

describe('IPC payloads', () => {
  it('accepts IDs and refuses paths or objects', () => {
    expect(asId('7f0c1b2a-0000-4000-8000-000000000000')).toBeTruthy();
    expect(asId('lighthouse-beacon')).toBe('lighthouse-beacon');
    for (const bad of ['../x', 'node.runtime', '', 'a b', {}, 1, null]) {
      expect(() => asId(bad)).toThrow();
    }
  });

  it('copies config values and refuses unusual keys or values', () => {
    expect(asConfigValues({ a: '1', b: ['x', 'y'] })).toEqual({
      a: '1',
      b: ['x', 'y'],
    });
    expect(() => asConfigValues(JSON.parse('{"__proto__": "x"}'))).toThrow();
    expect(() => asConfigValues({ a: { nested: true } })).toThrow();
    expect(() => asConfigValues({ a: 1 })).toThrow();
    expect(() => asConfigValues(['a'])).toThrow();
  });
});

describe('specs from requests', () => {
  it('uses the bundled spec, not the one in the request', () => {
    const spec = resolveNodeSpec({
      ...gethSpec,
      execution: { ...gethSpec.execution, imageName: 'evil/image' },
    });
    expect(spec.execution).toMatchObject({
      imageName: gethSpec.execution.imageName,
    });
  });

  it('refuses unknown specs', () => {
    expect(() => resolveNodeSpec({ specId: 'evil' })).toThrow('Unknown');
    expect(() => resolveNodeSpec({ specId: 'toString' })).toThrow('Unknown');
  });

  it('builds a package request from bundled specs and allowed clients', () => {
    const request = resolveAddNodePackageRequest(
      { specId: 'ethereum', execution: { services: [] } },
      [
        {
          serviceId: 'executionClient',
          serviceName: 'ignored',
          spec: { specId: 'geth', execution: { imageName: 'evil/image' } },
          initialConfigValues: { syncMode: 'snap' },
        },
        {
          serviceId: 'consensusClient',
          spec: { specId: 'lighthouse-beacon' },
        },
      ],
      {
        storageLocation: '/Volumes/Node SSD',
        configValues: { network: 'Mainnet' },
      },
    );
    expect(request.packageSpec.execution.services).toHaveLength(2);
    expect(request.services.map((s) => s.spec.specId)).toEqual([
      'geth',
      'lighthouse-beacon',
    ]);
    expect(request.services[0].spec.execution).toMatchObject({
      imageName: gethSpec.execution.imageName,
    });
    expect(request.services[0].serviceName).toBe('Execution Client');
    expect(request.settings.storageLocation).toBe('/Volumes/Node SSD');
  });

  it.each([
    { missing: 'both clients', services: [] },
    {
      missing: 'consensus',
      services: [{ serviceId: 'executionClient', spec: { specId: 'geth' } }],
    },
    {
      missing: 'execution',
      services: [
        { serviceId: 'consensusClient', spec: { specId: 'lighthouse-beacon' } },
      ],
    },
  ])('rejects an Ethereum package missing $missing', ({ services }) => {
    expect(() =>
      resolveAddNodePackageRequest({ specId: 'ethereum' }, services, {}),
    ).toThrow('requires');
  });

  it('refuses a client in the wrong service or a repeated service', () => {
    expect(() =>
      resolveAddNodePackageRequest(
        { specId: 'ethereum' },
        [
          {
            serviceId: 'executionClient',
            spec: { specId: 'lighthouse-beacon' },
          },
        ],
        {},
      ),
    ).toThrow("can't be used");
    expect(() =>
      resolveAddNodePackageRequest(
        { specId: 'ethereum' },
        [
          { serviceId: 'executionClient', spec: { specId: 'geth' } },
          { serviceId: 'executionClient', spec: { specId: 'geth' } },
        ],
        {},
      ),
    ).toThrow('has no service');
  });
});
