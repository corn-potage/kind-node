import { unwrapShellQuotes } from '../../common/commandArgs';
import type Node from '../../common/node';
import type { NodePackage } from '../../common/node';
import { type ConfigValuesMap, getConfigString } from '../../common/nodeConfig';
import type { DockerExecution } from '../../common/nodeSpec';
import type { ContainerNetwork } from './runtime';

/**
 * Which container ports are reachable from where.
 *
 * - Peer-to-peer ports are published on all interfaces, so other nodes on
 *   the internet can connect.
 * - RPC and other application ports are published on 127.0.0.1 only, so
 *   wallets and the app on this computer can use them but other devices on
 *   the network can't.
 * - When a package runs an execution and a consensus client together, they
 *   share a private Podman network. The consensus client reaches the Engine
 *   API there (still authenticated with the shared JWT secret), and the
 *   Engine API port isn't published at all.
 */

export const LOCAL_BIND_ADDRESS = '127.0.0.1';

/** An unlabelled container predates the loopback and private-network policy. */
export const NETWORK_POLICY_LABEL = 'io.kindnode.network-policy';
export const NETWORK_POLICY_VERSION = '1';

/** Peer-to-peer ports that must stay reachable from the internet. */
export const PUBLIC_PORT_KEYS = [
  'p2pPorts',
  'p2pPortsTcp',
  'p2pPortsUdp',
  'quicPort',
  'quicPortUdp',
  // Farcaster hubs sync with each other over this gRPC port.
  'gRpcPort',
] as const;

/** Application ports, published on this computer only. */
export const LOCAL_PORT_KEYS = [
  'httpPort',
  'webSocketsPort',
  'enginePort',
] as const;

/** Name the execution client has on its package's private network. */
export const EXECUTION_NETWORK_ALIAS = 'execution';

export type PrivateNetwork = {
  name: string;
  packageId: string;
  role: 'execution' | 'consensus';
  executionNode: Node;
};

export const getPrivateNetworkName = (packageId: string) =>
  `kindnode-${packageId}`;

const usesOwnNetworkMode = (node: Node) => {
  const raw = (node.spec?.execution as DockerExecution | undefined)?.input
    ?.docker?.raw;
  return typeof raw === 'string' && /(^|\s)--net(work)?[=\s]/u.test(raw);
};

/**
 * Returns the private network a package service joins, or undefined for
 * nodes outside a package with both an execution and a consensus client.
 */
export const getPrivateNetworkForNode = (
  node: Node,
  nodePackage: NodePackage | undefined,
  getNode: (id: string) => Node | undefined,
): PrivateNetwork | undefined => {
  if (!nodePackage) return undefined;
  const execution = nodePackage.services.find(
    (service) => service.serviceId === 'executionClient',
  );
  const consensus = nodePackage.services.find(
    (service) => service.serviceId === 'consensusClient',
  );
  if (!execution || !consensus) return undefined;
  const executionNode = getNode(execution.node.id);
  const consensusNode = getNode(consensus.node.id);
  if (!executionNode || !consensusNode) return undefined;
  if (usesOwnNetworkMode(executionNode) || usesOwnNetworkMode(consensusNode)) {
    return undefined;
  }
  let role: PrivateNetwork['role'];
  if (node.id === executionNode.id) role = 'execution';
  else if (node.id === consensusNode.id) role = 'consensus';
  else return undefined;
  return {
    name: getPrivateNetworkName(nodePackage.id),
    packageId: nodePackage.id,
    role,
    executionNode,
  };
};

export const getContainerNetwork = (
  network: PrivateNetwork | undefined,
): ContainerNetwork | undefined => {
  if (!network) return undefined;
  return network.role === 'execution'
    ? { name: network.name, alias: EXECUTION_NETWORK_ALIAS }
    : { name: network.name };
};

const LOCAL_HOSTNAMES = new Set([
  'host.containers.internal',
  'host.docker.internal',
  'localhost',
  '127.0.0.1',
]);

/**
 * Points a URL that reached the execution client through the host at its
 * private network name instead. Other URLs (a remote client the user chose)
 * are left alone. Without a port, `defaultPort` is added.
 */
const toPrivateNetworkUrl = (value: string, defaultPort?: string) => {
  const unquoted = unwrapShellQuotes(value);
  let url: URL;
  try {
    url = new URL(unquoted);
  } catch {
    return value;
  }
  if (!LOCAL_HOSTNAMES.has(url.hostname)) return value;
  url.hostname = EXECUTION_NETWORK_ALIAS;
  if (!url.port && defaultPort) url.port = defaultPort;
  const result = url.href;
  // URL adds a trailing slash to bare origins; keep the stored shape.
  return unquoted.endsWith('/') || url.pathname !== '/'
    ? result
    : result.replace(/\/$/u, '');
};

const getPortValue = (node: Node, key: string) => {
  const value =
    node.config.configValuesMap[key] ||
    node.spec.configTranslation?.[key]?.defaultValue;
  return typeof value === 'string' ? value : undefined;
};

const ENGINE_ENDPOINT_KEYS = [
  'executionEndpoint',
  'l2executionEndpoint',
  'l2EngineUrl',
];
const EXECUTION_RPC_URL_KEYS = ['l2RpcUrl'];
const HOST_ALLOW_LIST_KEYS = [
  'authVirtualHosts',
  'engineHostAllowList',
  'httpVirtualHosts',
  'hostAllowList',
];

/**
 * Config values adjusted for the private network, for building the run
 * command only. The stored config is not changed, so turning the policy
 * off again restores the earlier behavior.
 */
export const applyPrivateNetworkConfig = (
  node: Node,
  network: PrivateNetwork | undefined,
): ConfigValuesMap => {
  const values = { ...node.config.configValuesMap };
  if (!network) return values;

  if (network.role === 'consensus') {
    const enginePort = getPortValue(network.executionNode, 'enginePort');
    const httpPort = getPortValue(network.executionNode, 'httpPort');
    for (const key of ENGINE_ENDPOINT_KEYS) {
      const value = getConfigString(values, key);
      if (value) values[key] = toPrivateNetworkUrl(value, enginePort);
    }
    for (const key of EXECUTION_RPC_URL_KEYS) {
      const value = getConfigString(values, key);
      if (value) values[key] = toPrivateNetworkUrl(value, httpPort);
    }
  } else {
    // Clients check the Host header; allow the private network name.
    for (const key of HOST_ALLOW_LIST_KEYS) {
      if (!node.spec.configTranslation?.[key]) continue;
      const current =
        values[key] ??
        (node.spec.configTranslation[key].defaultValue as string | undefined);
      if (typeof current !== 'string' || current === '') continue;
      const hosts = unwrapShellQuotes(current)
        .split(',')
        .map((host) => host.trim());
      if (hosts.includes('*') || hosts.includes(EXECUTION_NETWORK_ALIAS)) {
        continue;
      }
      values[key] = [...hosts, EXECUTION_NETWORK_ALIAS].join(',');
    }
  }
  return values;
};
