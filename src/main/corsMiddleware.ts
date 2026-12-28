import type {
  BrowserWindow,
  OnBeforeSendHeadersListenerDetails,
} from 'electron';
import type Node from '../common/node';
import { getNodes } from './state/nodes';

/**
 * Node clients only accept browser requests from origins they were told
 * about (`--http.corsdomain http://localhost` and similar), but the app page
 * is served from file://. For requests from the app's own window to a
 * node's HTTP or WebSocket RPC port, this sets the Origin those clients
 * expect and allows the response. Other requests, other windows and other
 * local ports (including the Engine API) are left alone, so a page can't
 * use the app to reach arbitrary local services.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const RPC_PORT_KEYS = ['httpPort', 'webSocketsPort'] as const;

/** HTTP and WebSocket RPC ports of the user's nodes. */
export const getNodeRpcPorts = (nodes: Node[]): Set<string> => {
  const ports = new Set<string>();
  for (const node of nodes) {
    for (const key of RPC_PORT_KEYS) {
      const value =
        node?.config?.configValuesMap?.[key] ||
        node?.spec?.configTranslation?.[key]?.defaultValue;
      if (typeof value === 'string' && /^\d{1,5}$/u.test(value)) {
        ports.add(value);
      }
    }
  }
  return ports;
};

export const isLocalRpcRequest = (
  rawUrl: string,
  rpcPorts: Set<string>,
): boolean => {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (!['http:', 'ws:'].includes(url.protocol)) return false;
  if (!LOCAL_HOSTS.has(url.hostname)) return false;
  return url.port !== '' && rpcPorts.has(url.port);
};

const LOCAL_URL_FILTER = {
  urls: [
    'http://localhost/*',
    'http://localhost:*/*',
    'ws://localhost/*',
    'ws://localhost:*/*',
    'http://127.0.0.1:*/*',
    'ws://127.0.0.1:*/*',
  ],
};

export const setCorsForKindNode = (mainWindow: BrowserWindow) => {
  const { webContents } = mainWindow;
  // Reading the store parses it from disk, so cache the ports briefly.
  let cachedPorts = { ports: new Set<string>(), readAt: 0 };
  const getRpcPorts = () => {
    if (Date.now() - cachedPorts.readAt > 5000) {
      cachedPorts = { ports: getNodeRpcPorts(getNodes()), readAt: Date.now() };
    }
    return cachedPorts.ports;
  };
  const isAppRpcRequest = (details: {
    url: string;
    webContentsId?: number;
  }) =>
    details.webContentsId === webContents.id &&
    isLocalRpcRequest(details.url, getRpcPorts());

  webContents.session.webRequest.onBeforeSendHeaders(
    LOCAL_URL_FILTER,
    (details: OnBeforeSendHeadersListenerDetails, callback) => {
      if (isAppRpcRequest(details)) {
        details.requestHeaders.Origin = 'http://localhost';
      }
      callback({ requestHeaders: details.requestHeaders });
    },
  );
  webContents.session.webRequest.onHeadersReceived(
    LOCAL_URL_FILTER,
    (details, callback) => {
      if (!isAppRpcRequest(details)) {
        callback({});
        return;
      }
      const responseHeaders = { ...(details.responseHeaders ?? {}) };
      // Some servers use lower-case names. Chrome combines both and fails
      // CORS for having two values, so remove any existing variant.
      for (const name of Object.keys(responseHeaders)) {
        if (/^access-control-allow-(origin|headers)$/iu.test(name)) {
          delete responseHeaders[name];
        }
      }
      responseHeaders['Access-Control-Allow-Headers'] = ['Content-Type'];
      responseHeaders['Access-Control-Allow-Origin'] = ['*'];
      callback({ responseHeaders });
    },
  );
};
