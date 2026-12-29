import { assertPort, unwrapShellQuotes } from '../common/commandArgs';
import type { PackageHealth } from '../common/health';
import type Node from '../common/node';
import { type NodePackage, NodeStatus } from '../common/node';
import {
  type ConfigValuesMap,
  getConfigString,
  getNetwork,
} from '../common/nodeConfig';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../common/nodeSpec';
import {
  EXECUTION_NETWORK_ALIAS,
  applyPrivateNetworkConfig,
  getPrivateNetworkForNode,
} from './containers/networkPolicy';
import { networks } from './health/rpc';
import { subscribeRuntime } from './health/runtime';
import { areNodeStartsBlocked } from './nodeOperations';

type Candidate = {
  serviceId: string;
  spec: NodeSpecification;
  initialConfigValues?: ConfigValuesMap;
};

// The support matrix comes from the package's allowed clients and each
// candidate's own network translations. Never silently fall back to Mainnet.
export const validatePair = (
  pkg: NodePackageSpecification,
  services: Candidate[],
  network = 'Mainnet',
) => {
  if (pkg.specId !== 'ethereum') return;
  if (!networks.has(network)) throw new Error('Unsupported Ethereum network.');
  for (const service of services) {
    if (
      !pkg.execution?.services?.some((s) => s.serviceId === service.serviceId)
    )
      throw new Error(
        `${pkg.displayName} has no service ${service.serviceId}.`,
      );
  }
  for (const [id, translation] of [
    ['executionClient', 'eth-l1'],
    ['consensusClient', 'eth-l1-beacon'],
  ]) {
    const matches = services.filter((s) => s.serviceId === id);
    const definition = pkg.execution.services.find((s) => s.serviceId === id);
    const service = matches[0];
    if (
      matches.length !== 1 ||
      service.spec.rpcTranslation !== translation ||
      !definition?.nodeOptions?.some(
        (option) =>
          (typeof option === 'string' ? option : option.specId) ===
          service.spec.specId,
      )
    ) {
      throw new Error(`Incompatible Ethereum ${id}.`);
    }
    const { spec, initialConfigValues } = service;
    const control = spec.configTranslation?.network?.uiControl;
    const configured =
      initialConfigValues?.network ??
      spec.execution.input?.defaultConfig?.network ??
      spec.configTranslation?.network?.defaultValue;
    if (
      configured !== network ||
      control?.type !== 'select/single' ||
      !control.controlTranslations.some((option) => option.value === network)
    ) {
      throw new Error(`${spec.displayName} must support and use ${network}.`);
    }
    const tag = initialConfigValues?.serviceVersion;
    if (tag && (typeof tag !== 'string' || !/^[\w][\w.-]{0,127}$/u.test(tag)))
      throw new Error('Invalid client image tag.');
  }
};

export const validateUpgrade = (
  pkg: NodePackage,
  proposed: Node,
  lookup: (id: string) => Node | undefined,
) => {
  // An update changes a client's version, never which client it is.
  if (lookup(proposed.id)?.spec.specId !== proposed.spec.specId)
    throw new Error('The client pair has changed.');
  const resolve = (id: string) => (id === proposed.id ? proposed : lookup(id));
  const services = pkg.services.map(({ serviceId, node }) => {
    const current = resolve(node.id);
    if (!current) throw new Error('The client pair has changed.');
    return {
      serviceId,
      spec: current.spec,
      initialConfigValues: current.config.configValuesMap,
    };
  });
  validatePair(
    pkg.spec,
    services,
    getConfigString(pkg.config.configValuesMap, 'network'),
  );
  const consensus = resolve(
    pkg.services.find((s) => s.serviceId === 'consensusClient').node.id,
  );
  const network = getPrivateNetworkForNode(consensus, pkg, resolve);
  if (!network)
    throw new Error('The client pair needs a private Engine API connection.');
  const el = network.executionNode;
  const port = assertPort(
    el.config.configValuesMap.enginePort ||
      el.spec.configTranslation?.enginePort?.defaultValue,
  );
  const endpoint = getConfigString(
    applyPrivateNetworkConfig(consensus, network),
    'executionEndpoint',
  );
  if (!endpoint)
    throw new Error('The client pair needs a private Engine API connection.');
  const url = new URL(unwrapShellQuotes(endpoint));
  if (
    url.hostname !== EXECUTION_NETWORK_ALIAS ||
    url.port !== port ||
    url.protocol !== 'http:'
  )
    throw new Error(
      'Check the execution endpoint before updating this client pair.',
    );
};

// Connectivity is verifiable during a long initial sync. A matching stale
// RPC cache or a beacon client reporting el_offline is insufficient.
export const pairConnected = (
  pkg: NodePackage,
  snapshot: PackageHealth,
  after: number,
  now: number,
) => {
  const network = getNetwork(pkg.config.configValuesMap);
  if (
    !networks.has(network) ||
    snapshot.packageId !== pkg.id ||
    snapshot.network !== network ||
    snapshot.issues.some((issue) =>
      [
        'stalled',
        'clockSkew',
        'divergentHeads',
        'executionOffline',
        'networkMismatch',
      ].includes(issue),
    )
  )
    return false;
  return ['executionClient', 'consensusClient'].every((role) => {
    const service = pkg.services.find((s) => s.serviceId === role);
    const client = service && snapshot.clients[service.node.id];
    const reading = client?.reading;
    return (
      client?.serviceId === role &&
      client.available &&
      client.containerStatus === NodeStatus.running &&
      reading &&
      reading.observedAt >= after &&
      reading.observedAt <= now &&
      now - reading.observedAt <= 30000 &&
      reading.chainId === networks.get(network)?.id &&
      (role !== 'consensusClient' || reading.executionOffline === false)
    );
  });
};

/** How long an update waits for the pair check before checking later. */
export const UPGRADE_CHECK_WAIT_MS = 3 * 60 * 1000;

/**
 * Waits for an updated client pair to connect. Resolves 'verified' when it
 * does, or 'pending' when the pair is still running but hasn't answered yet,
 * as opening a large database can take longer than this wait. A lifecycle
 * interruption defers verification without a slow-client warning. Rejects only on
 * a definite failure: a client stopped, or the clients disagree on the
 * network.
 */
export const verifyUpgrade = (pkg: NodePackage, after: number) =>
  new Promise<'verified' | 'pending' | 'interrupted'>((resolve, reject) => {
    const finish = (result: 'verified' | 'pending' | 'interrupted' | Error) => {
      clearInterval(timer);
      unsubscribe();
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const timer = setInterval(() => {
      if (areNodeStartsBlocked()) finish('interrupted');
      else if (Date.now() - after >= UPGRADE_CHECK_WAIT_MS) finish('pending');
    }, 1000);
    const unsubscribe = subscribeRuntime((change) => {
      if (areNodeStartsBlocked()) return finish('interrupted');
      if (change.kind !== 'health' || change.id !== pkg.id || !change.value)
        return;
      const snapshot = change.value;
      const stopped =
        snapshot.observedAt >= after &&
        Object.values(snapshot.clients).some((client) =>
          [NodeStatus.errorRunning, NodeStatus.errorStarting].includes(
            client.containerStatus,
          ),
        );
      if (snapshot.issues.includes('networkMismatch'))
        finish(new Error('the clients disagree on the Ethereum network'));
      else if (stopped) finish(new Error('a client stopped unexpectedly'));
      else if (pairConnected(pkg, snapshot, after, Date.now()))
        finish('verified');
    });
  });
