import { assertPort } from '../../common/commandArgs';
import type { Reading } from '../../common/health';
import type Node from '../../common/node';

export const networks = new Map([
  [
    'Mainnet',
    { id: 1, genesis: 1606824023, publicHost: 'ethereum-rpc.publicnode.com' },
  ],
  [
    'Sepolia',
    {
      id: 11155111,
      genesis: 1655733600,
      publicHost: 'ethereum-sepolia-rpc.publicnode.com',
    },
  ],
  [
    'Hoodi',
    {
      id: 560048,
      genesis: 1742213400,
      publicHost: 'ethereum-hoodi-rpc.publicnode.com',
    },
  ],
]);

// Beacon blocks can include transactions. Bound the decoded body as well
// as the time spent waiting for headers and streaming the response.
const maxBytes = 16 * 1024 * 1024;
export const requestJson = async (
  url: string,
  signal: AbortSignal,
  body?: string,
): Promise<unknown> => {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const timeout = AbortSignal.timeout(4000);
    const requestSignal = AbortSignal.any([signal, timeout]);
    try {
      const response = await fetch(url, {
        signal: requestSignal,
        redirect: 'error',
        method: body ? 'POST' : 'GET',
        headers: body
          ? { 'Content-Type': 'application/json', Accept: 'application/json' }
          : { Accept: 'application/json' },
        body,
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        if (response.status >= 500 && !attempt) continue;
        throw new Error('RPC request failed');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) throw new Error('RPC response too large');
        chunks.push(Buffer.from(chunk));
      }
      requestSignal.throwIfAborted();
      return JSON.parse(Buffer.concat(chunks).toString());
    } catch (error) {
      if (
        attempt ||
        signal.aborted ||
        (!timeout.aborted && !(error instanceof TypeError))
      )
        throw error;
    }
  }
};

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid RPC object');
  return value as Record<string, unknown>;
};
const integer = (value: unknown) => {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !/^(?:0x[\da-f]+|\d+)$/iu.test(value))
  )
    throw new Error('Invalid RPC quantity');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error('Invalid RPC quantity');
  return n;
};
const flag = (value: unknown) => {
  if (typeof value !== 'boolean') throw new Error('Invalid RPC flag');
  return value;
};
const version = (value: unknown) =>
  typeof value === 'string' ? value.slice(0, 160) : undefined;

const executionRpc =
  (url: string, signal: AbortSignal) =>
  async (method: string, params: unknown[] = []) => {
    const response = record(
      await requestJson(
        url,
        signal,
        JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      ),
    );
    if (
      response.jsonrpc !== '2.0' ||
      response.id !== 1 ||
      'error' in response ||
      response.result == null
    )
      throw new Error('Invalid JSON-RPC response');
    return response.result;
  };

export const publicHeight = async (network: string, signal: AbortSignal) => {
  const chain = networks.get(network);
  if (!chain) return;
  const rpc = executionRpc(`https://${chain.publicHost}`, signal);
  if (integer(await rpc('eth_chainId')) !== chain.id) return;
  return integer(await rpc('eth_blockNumber'));
};

// Keep the bundled rpcTranslation identifiers and normalize both protocols
// here. A client may answer while its head is still unavailable during sync.
export const readClient = async (
  node: Node,
  signal: AbortSignal,
): Promise<Reading> => {
  const port = assertPort(
    node.config.configValuesMap.httpPort ||
      node.spec.configTranslation?.httpPort?.defaultValue,
  );
  const url = `http://127.0.0.1:${port}`;
  const observedAt = Date.now();
  if (node.spec.rpcTranslation === 'eth-l1') {
    const rpc = executionRpc(url, signal);
    const [id, peers, sync, head, name] = await Promise.all([
      rpc('eth_chainId'),
      rpc('net_peerCount'),
      rpc('eth_syncing'),
      rpc('eth_getBlockByNumber', ['latest', false])
        .then((result) => {
          const head = record(result);
          return {
            block: integer(head.number),
            timestamp: integer(head.timestamp),
          };
        })
        .catch((): undefined => undefined),
      rpc('web3_clientVersion').catch((): undefined => undefined),
    ]);
    // The head can be absent or incomplete while the state sync is running.
    // A valid eth_syncing response still supplies the client's progress.
    const { block, timestamp } = head ?? {};
    const current = sync === false ? block : integer(record(sync).currentBlock);
    if (current === undefined) throw new Error('Execution head is missing');
    const target =
      sync === false ? current : integer(record(sync).highestBlock);
    return {
      observedAt,
      chainId: integer(id),
      peers: integer(peers),
      current,
      target,
      block,
      timestamp,
      syncing: sync !== false || current === 0,
      version: version(name),
    };
  }
  if (node.spec.rpcTranslation !== 'eth-l1-beacon')
    throw new Error('Unsupported RPC translation');
  const beacon = async (path: string) =>
    record(record(await requestJson(`${url}/eth/${path}`, signal)).data);
  const [spec, peers, sync, head, name] = await Promise.all([
    beacon('v1/config/spec'),
    beacon('v1/node/peer_count'),
    beacon('v1/node/syncing'),
    requestJson(`${url}/eth/v1/beacon/blinded_blocks/head`, signal)
      .catch(() => requestJson(`${url}/eth/v2/beacon/blocks/head`, signal))
      .then(record)
      .catch((): undefined => undefined),
    beacon('v1/node/version').catch((): undefined => undefined),
  ]);
  const current = integer(sync.head_slot);
  const distance = integer(sync.sync_distance);
  const target = integer(current + distance);
  const syncing = flag(sync.is_syncing);
  const headOptimistic = head?.execution_optimistic;
  const optimistic = flag(sync.is_optimistic) || headOptimistic === true;
  const executionOffline =
    sync.el_offline === undefined ? undefined : flag(sync.el_offline);
  let block: number | undefined;
  let timestamp: number | undefined;
  if (
    head &&
    (headOptimistic === undefined || typeof headOptimistic === 'boolean')
  ) {
    try {
      const message = record(record(head.data).message);
      const body = record(message.body);
      const payload = body.execution_payload_header ?? body.execution_payload;
      if (payload && Math.abs(integer(message.slot) - current) <= 1) {
        const parsedBlock = integer(record(payload).block_number);
        timestamp = integer(record(payload).timestamp);
        block = parsedBlock;
      }
    } catch {
      // An incomplete head cannot prove synchronization, but it must not
      // discard the valid progress from /eth/v1/node/syncing.
    }
  }
  return {
    observedAt,
    chainId: integer(spec.DEPOSIT_CHAIN_ID),
    peers: integer(peers.connected),
    current,
    target,
    block,
    timestamp,
    distance,
    syncing,
    optimistic,
    executionOffline,
    version: version(name?.version),
  };
};
