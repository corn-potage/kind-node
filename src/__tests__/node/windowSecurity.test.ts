import { describe, expect, it, vi } from 'vitest';
import type Node from '../../common/node';
import { getNodeRpcPorts, isLocalRpcRequest } from '../../main/corsMiddleware';
import { isAllowedExternalUrl, isTraySender } from '../../main/windowSecurity';

vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }));
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../main/state/nodes', () => ({ getNodes: (): Node[] => [] }));

describe('external links', () => {
  it.each(['https://github.com/corn-potage/kind-node', 'http://example.com'])(
    'opens web addresses: %s',
    (url) => expect(isAllowedExternalUrl(url)).toBe(true),
  );

  it.each([
    'file:///etc/passwd',
    'smb://server/share',
    'javascript:alert(1)',
    'kind-node://x',
    'https://user:pass@example.com',
    'not a url',
  ])('refuses %s', (url) => expect(isAllowedExternalUrl(url)).toBe(false));
});

describe('local RPC access', () => {
  const nodes = [
    {
      config: { configValuesMap: { httpPort: '8545', enginePort: '8551' } },
      spec: { configTranslation: { webSocketsPort: { defaultValue: '8546' } } },
    },
    {
      config: { configValuesMap: {} },
      spec: { configTranslation: { httpPort: { defaultValue: '5052' } } },
    },
  ] as unknown as Node[];

  it('collects HTTP and WebSocket ports but not the Engine API', () => {
    expect([...getNodeRpcPorts(nodes)].sort()).toEqual([
      '5052',
      '8545',
      '8546',
    ]);
  });

  it('matches only local requests to node RPC ports', () => {
    const ports = getNodeRpcPorts(nodes);
    expect(isLocalRpcRequest('http://localhost:8545/', ports)).toBe(true);
    expect(isLocalRpcRequest('ws://127.0.0.1:8546', ports)).toBe(true);
    expect(isLocalRpcRequest('http://localhost:5052/eth/v1/node', ports)).toBe(
      true,
    );
    expect(isLocalRpcRequest('http://localhost:8551/', ports)).toBe(false);
    expect(isLocalRpcRequest('http://localhost:3000/', ports)).toBe(false);
    expect(isLocalRpcRequest('http://localhost/', ports)).toBe(false);
    expect(isLocalRpcRequest('http://192.168.1.2:8545/', ports)).toBe(false);
    expect(isLocalRpcRequest('https://localhost:8545/', ports)).toBe(false);
  });
});

it('only accepts the current tray main frame at the local tray URL', () => {
  const url = 'file:///app/trayIndex.html';
  const mainFrame = { url };
  const sender = { isDestroyed: () => false, mainFrame };
  const window = {
    isDestroyed: () => false,
    webContents: sender,
  } as unknown as Electron.BrowserWindow;
  const event = {
    sender,
    senderFrame: mainFrame,
  } as unknown as Electron.IpcMainEvent;
  expect(isTraySender(event, window, url)).toBe(true);
  expect(isTraySender(event, window, 'file:///different')).toBe(false);
  expect(isTraySender({ ...event, senderFrame: null }, window, url)).toBe(
    false,
  );
  expect(isTraySender(event, null, url)).toBe(false);
});
