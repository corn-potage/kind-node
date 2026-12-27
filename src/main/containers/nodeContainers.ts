import type Node from '../../common/node';
import { NodeStatus, getContainerName } from '../../common/node';
import logger from '../logger';
import { assignPortsToNode } from '../ports';
import { getNodePackageByServiceNodeId } from '../state/nodePackages';
import {
  getNode as getStoredNode,
  updateNode as storeUpdateNode,
} from '../state/nodes';
import { ensureContainerEventWatch } from './containerMonitoring';
import { removeNodeContainers } from './containerOwnership';
import {
  buildInitSpec,
  buildRunSpec,
  getImageReference,
  needsInitCommand,
} from './containerSpec';
import {
  type PrivateNetwork,
  getPrivateNetworkForNode,
  getPrivateNetworkName,
} from './networkPolicy';
import { portBindings } from './portBindings';
import { getContainerRuntime } from './runtime';

/**
 * Container operations for one node, written against the container runtime
 * interface: preparing the image, running the init stage, replacing and
 * starting the client container, stopping it, and the package's private
 * network. Lifecycle code in nodeManager decides when to call these.
 */

/** The private network the node joins, from its package (if any). */
export const getNodeNetwork = (node: Node) =>
  getPrivateNetworkForNode(
    node,
    getNodePackageByServiceNodeId(node.id),
    getStoredNode,
  );

/** The run command as a copyable shell command, for people to read. */
export const getRunCommandForDisplay = (node: Node): string =>
  getContainerRuntime().formatRunCommand(
    buildRunSpec(node, getNodeNetwork(node)),
  );

/** Inspects the node's recorded container. Rejects if it has none. */
export const inspectNodeContainer = async (node: Node) => {
  const containerId = node.runtime.processIds?.find(Boolean);
  if (!containerId) throw new Error('The node has no recorded container.');
  return getContainerRuntime().inspect(containerId);
};

const PACKAGE_NETWORK_LABEL = 'io.kindnode.package';

const getOwnedPrivateNetwork = async (packageId: string) => {
  const name = getPrivateNetworkName(packageId);
  const network = (await getContainerRuntime().listNetworks()).find(
    (candidate) => candidate.name === name,
  );
  if (
    network &&
    (!network.id || network.labels[PACKAGE_NETWORK_LABEL] !== packageId)
  ) {
    throw new Error(`Network "${name}" is not owned by this node package.`);
  }
  return network;
};

/** Creates a labelled network, or reuses one owned by this package. */
export const ensurePackageNetwork = async (network: PrivateNetwork) => {
  if (await getOwnedPrivateNetwork(network.packageId)) return;
  try {
    await getContainerRuntime().createNetwork(network.name, {
      [PACKAGE_NETWORK_LABEL]: network.packageId,
    });
  } catch (error) {
    // Another start may have created it in the meantime.
    if (!(await getOwnedPrivateNetwork(network.packageId))) throw error;
  }
};

/** Removes only the network that still has this package's ownership label. */
export const removePackageNetwork = async (packageId: string) => {
  const network = await getOwnedPrivateNetwork(packageId);
  if (network) await getContainerRuntime().removeNetwork(network.id);
};

/**
 * Validates the container specs and makes the image available before a
 * running container is interrupted. A local image also works offline.
 */
export const prepareNodeStart = async (node: Node) => {
  const network = getNodeNetwork(node);
  buildRunSpec(node, network);
  if (needsInitCommand(node)) buildInitSpec(node, network);
  const image = getImageReference(node);
  const runtime = getContainerRuntime();
  if (!(await runtime.imageExists(image))) await runtime.pullImage(image);
  return image;
};

/**
 * Runs the spec's one-time init command if it hasn't completed yet. The stage
 * is only recorded after the command succeeds, so a failed or interrupted
 * initialization runs again on the next start instead of being skipped.
 */
const runInitCommandStage = async (node: Node): Promise<Node> => {
  if (!needsInitCommand(node)) return node;
  try {
    const initData = await getContainerRuntime().run(
      buildInitSpec(node, getNodeNetwork(node)),
    );
    logger.info(`Init node command results: ${initData}`);
  } catch (err) {
    logger.error(`Error: Init node command error: ${err}`);
    throw new Error(
      `Initialization failed and will be retried on the next start. ${err instanceof Error ? err.message : err}`,
      { cause: err },
    );
  } finally {
    logger.info('Removing container used for init node command');
    try {
      await removeNodeContainers(node);
    } catch {
      logger.info('Continuing start node.');
    }
  }
  const initializedNode = {
    ...node,
    runtime: { ...node.runtime, initCommandCompleted: true },
  };
  storeUpdateNode(initializedNode);
  return initializedNode;
};

const PORT_CONFLICT =
  /address already in use|port is already allocated|EADDRINUSE/iu;

/**
 * Replaces the node's container with a new one and returns its ID. The image
 * from prepareNodeStart is reused; otherwise it is pulled first.
 */
export const startNodeContainer = async (
  node: Node,
  preparedImage?: string,
): Promise<string[]> => {
  const runtime = getContainerRuntime();
  await runtime.prepare();
  ensureContainerEventWatch();

  const image = getImageReference(node);
  if (preparedImage !== image) {
    node.status = NodeStatus.updating;
    storeUpdateNode(node);
    await runtime.pullImage(image);
  }

  node.status = NodeStatus.starting;
  storeUpdateNode(node);

  const network = getNodeNetwork(node);
  // Reject malformed CLI input before removing the previous container.
  buildRunSpec(node, network);
  if (network) await ensurePackageNetwork(network);
  // Start and retry must apply the same ownership checks as the migration.
  await removeNodeContainers(node);

  // A host process may take a port between the probe and the engine's bind,
  // or the conflict may only be visible inside the VM. Retry once.
  let candidate = node;
  let conflict: number | undefined;
  for (let attempt = 0; ; attempt++) {
    if (node.spec.configTranslation || !candidate.runtime.initialized)
      candidate = await assignPortsToNode(candidate, conflict);
    try {
      candidate = await runInitCommandStage(candidate);
      if (!candidate.runtime.initialized) {
        candidate.runtime.initialized = true;
        candidate.runtime.portsAssigned = true;
        storeUpdateNode(candidate);
      }
      const containerId = await runtime.run(
        buildRunSpec(candidate, getNodeNetwork(candidate)),
      );
      return [containerId];
    } catch (error) {
      const message = String(error);
      if (attempt || !PORT_CONFLICT.test(message)) throw error;
      conflict = portBindings(candidate, !network).find(({ port }) =>
        message.match(/\d+/gu)?.includes(String(port)),
      )?.port;
      await removeNodeContainers(candidate);
    }
  }
};

/**
 * Stops the node's container by name, or by its recorded ID if the name was
 * changed outside KindNode.
 */
export const stopNodeContainer = async (node: Node) => {
  const runtime = getContainerRuntime();
  const containerName = getContainerName(node);
  try {
    await runtime.stop(containerName);
    logger.info(`Container stopped by name ${containerName}`);
    return;
  } catch {
    logger.info('No containers to stop by name.');
  }
  const [containerId] = node.runtime.processIds ?? [];
  if (!containerId) {
    throw new Error('Unable to stop the node. No containerIds found.');
  }
  await runtime.stop(containerId);
};
