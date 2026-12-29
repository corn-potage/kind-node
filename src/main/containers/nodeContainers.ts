import {
  checkDataCompatibility,
  newerVersion,
  parseClientVersion,
} from '../../common/dataCompatibility';
import type Node from '../../common/node';
import { type ImageRecord, NodeStatus } from '../../common/node';
import logger from '../logger';
import { prepareTekuCheckpoint } from '../podman/tekuCheckpoint';
import { assignPortsToNode } from '../ports';
import { getNodePackageByServiceNodeId } from '../state/nodePackages';
import {
  getNode as getStoredNode,
  updateNode as storeUpdateNode,
} from '../state/nodes';
import { previousRunRisk } from '../upgradeRecovery';
import { ensureContainerEventWatch } from './containerMonitoring';
import { findContainerIds, removeNodeContainers } from './containerOwnership';
import {
  buildInitSpec,
  buildRunSpec,
  getImageReference,
  getRetainedImageReference,
  getRunImage,
  needsInitCommand,
} from './containerSpec';
import {
  type PrivateNetwork,
  getPrivateNetworkForNode,
  getPrivateNetworkName,
} from './networkPolicy';
import { portBindings } from './portBindings';
import { type ImageIdentity, getContainerRuntime } from './runtime';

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
  // Network migration removes the old container before startNodeContainer.
  if (node.runtime.initialized || node.runtime.processIds?.length)
    await rememberLegacyImage(node, getImageReference(node));
  const image =
    node.runtime.pinnedImageId ?? recordedImage(node)?.id ?? getRunImage(node);
  const runtime = getContainerRuntime();
  if (!(await runtime.imageExists(image))) {
    if (node.runtime.pinnedImageId || recordedImage(node))
      throw new Error(
        'The recorded image is unavailable. Update the client before starting.',
      );
    await runtime.pullImage(image);
  }
  return image;
};

const OCI_VERSION = 'org.opencontainers.image.version';

/**
 * The client version of an image: its tag when the tag is a version,
 * otherwise a version label. Labels are inherited from the base image, and
 * Ubuntu labels its own release as the image version, so the OCI label only
 * counts when the image doesn't also carry the base image's name.
 */
export const getImageVersion = (identity: ImageIdentity, reference: string) => {
  const name = reference.slice(reference.lastIndexOf('/') + 1);
  const tag = name.includes(':') ? name.slice(name.indexOf(':') + 1) : '';
  if (parseClientVersion(tag)) return tag;
  const { labels } = identity;
  const candidates = [
    labels.version,
    labels['org.opencontainers.image.ref.name']
      ? undefined
      : labels[OCI_VERSION],
  ];
  return candidates.find((value) => parseClientVersion(value));
};

/**
 * On the first start after migration, recover the image that opened the data
 * before a pull can move its tag. Another node may already have pulled it,
 * so prefer the recorded container's immutable image over the shared tag.
 */
const rememberLegacyImage = async (node: Node, reference: string) => {
  const { runtime } = node;
  if (runtime.image || (!runtime.initialized && !runtime.processIds?.length))
    return;
  const from = runtime.upgrade?.from;
  const oldReference = from?.spec
    ? getImageReference({
        ...node,
        spec: from.spec,
        config: { ...node.config, configValuesMap: from.configValuesMap },
      })
    : reference;
  const container = runtime.processIds?.length
    ? await inspectNodeContainer(node).catch((): undefined => undefined)
    : undefined;
  const oldId = container?.imageId ?? oldReference;
  const engine = getContainerRuntime();
  const priorReference = container?.image ?? oldReference;
  if (await engine.imageExists(oldId)) {
    const identity = await engine.inspectImage(oldId);
    runtime.image = {
      reference: oldReference,
      id: identity.id,
      version: getImageVersion(identity, priorReference),
    };
    if (from && !from.id) Object.assign(from, runtime.image);
  }
  runtime.dataVersion ??=
    runtime.image?.version ??
    (parseClientVersion(priorReference) ? priorReference : undefined);
  if (runtime.image || runtime.dataVersion) storeUpdateNode(node);
};

// A new spec update has no target ID until staging. Otherwise reuse the
// immutable identity while the configured reference remains unchanged.
const recordedImage = (node: Node) => {
  const { image, upgrade } = node.runtime;
  if (upgrade) {
    const { id, reference, version } = upgrade.to;
    if (!id) return;
    if (reference === getImageReference(node))
      return { id, reference, version };
  }
  if (image?.id && image.reference === getImageReference(node)) return image;
};

const resolveClientImage = async (
  node: Node,
  preparedImage: string | undefined,
): Promise<ImageRecord> => {
  const runtime = getContainerRuntime();
  const pinned = node.runtime.pinnedImageId;
  if (pinned) {
    const identity = await runtime.inspectImage(pinned).catch((error) => {
      throw new Error(
        `The previous ${node.spec.displayName} version that KindNode went back to is no longer available. Update the client to continue.`,
        { cause: error },
      );
    });
    return {
      reference: pinned,
      id: identity.id,
      version:
        node.runtime.image?.id === identity.id
          ? node.runtime.image.version
          : getImageVersion(identity, ''),
    };
  }
  const reference = getImageReference(node);
  await rememberLegacyImage(node, reference);
  const recorded = recordedImage(node);
  if (recorded) {
    if (!(await runtime.imageExists(recorded.id)))
      throw new Error(
        'The previous image is unavailable. Update the client before starting.',
      );
    return recorded;
  }
  if (preparedImage !== reference) {
    node.status = NodeStatus.updating;
    storeUpdateNode(node);
    try {
      await runtime.pullImage(reference);
    } catch (error) {
      if (!(await runtime.imageExists(reference))) throw error;
      logger.error(
        `Could not pull ${reference}. Starting with the local image.`,
        error,
      );
    }
  }
  const identity = await runtime.inspectImage(reference);
  return {
    reference,
    id: identity.id,
    version: getImageVersion(identity, reference),
  };
};

/**
 * Checks that the image can open the client's data and records a version
 * change, so it can be verified and, if it fails, undone. The previous image
 * gets a KindNode tag so a moved tag or an image prune can't remove it.
 */
const stageImage = async (node: Node, image: ImageRecord) => {
  const runtime = getContainerRuntime();
  const previous = node.runtime.image;
  const changed = !!previous && previous.id !== image.id;
  const compatibility = checkDataCompatibility(
    node.spec.specId,
    node.runtime.dataVersion ?? previous?.version,
    image.version,
  );
  if (!compatibility.compatible) {
    // A moved tag must not take a client to data it can't open. Keep the
    // version it had, which an update with new settings can't do.
    if (
      changed &&
      !node.runtime.upgrade?.from.spec &&
      checkDataCompatibility(
        node.spec.specId,
        node.runtime.dataVersion,
        previous.version,
      ).compatible &&
      (await runtime.imageExists(previous.id))
    ) {
      logger.error(
        `${compatibility.reason} Keeping ${node.spec.displayName} ${previous.version ?? previous.id}.`,
      );
      await runtime.tagImage(previous.id, getRetainedImageReference(node));
      node.runtime.pinnedImageId = previous.id;
      node.runtime.upgrade = undefined;
      return previous;
    }
    throw new Error(compatibility.reason);
  }
  if (changed) {
    const prior = node.runtime.upgrade;
    const risk = previousRunRisk(prior);
    if (risk.rollbackBlocked && prior?.from.id === image.id)
      throw new Error(
        'The previous image may no longer be able to read the data.',
      );
    node.runtime.upgrade = {
      from: { ...previous, specVersion: node.spec.version },
      startedAtMs: Date.now(),
      ...prior,
      ...risk,
      to: { ...image, specVersion: node.spec.version },
    };
    await runtime
      .tagImage(
        node.runtime.upgrade.from.id ?? previous.id,
        getRetainedImageReference(node),
      )
      .catch((error) =>
        logger.error('Unable to keep the previous client image', error),
      );
  } else if (node.runtime.upgrade) {
    node.runtime.upgrade = {
      ...node.runtime.upgrade,
      to: { ...node.runtime.upgrade.to, ...image },
    };
  }
  return image;
};

/**
 * Records that the image is about to open the client's data. Saved before
 * the container starts, so an interrupted start is treated as having run.
 */
const recordImageRun = (node: Node, image: ImageRecord) => {
  node.runtime.image = image;
  node.runtime.dataVersion = newerVersion(
    node.runtime.dataVersion,
    image.version,
  );
  if (node.runtime.upgrade)
    node.runtime.upgrade = { ...node.runtime.upgrade, ran: true };
  storeUpdateNode(node);
};

/**
 * Runs the spec's one-time init command if it hasn't completed yet. The stage
 * is only recorded after the command succeeds, so a failed or interrupted
 * initialization runs again on the next start instead of being skipped.
 */
const runInitCommandStage = async (
  node: Node,
  imageId: string,
): Promise<Node> => {
  if (!needsInitCommand(node)) return node;
  try {
    const initData = await getContainerRuntime().run(
      buildInitSpec(node, getNodeNetwork(node), imageId),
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

  const image = await stageImage(
    node,
    await resolveClientImage(node, preparedImage),
  );

  node.status = NodeStatus.starting;
  storeUpdateNode(node);

  const network = getNodeNetwork(node);
  // Reject malformed CLI input before removing the previous container.
  const spec = buildRunSpec(node, network);
  if (network) await ensurePackageNetwork(network);
  const checkpoint = await prepareTekuCheckpoint(
    node,
    spec.command,
    runtime.recentLogs,
  );
  try {
    // Start and retry must apply the same ownership checks as the migration.
    await removeNodeContainers(node);
    recordImageRun(node, image);

    // A host process may take a port between the probe and the engine's bind,
    // or the conflict may only be visible inside the VM. Retry once.
    let candidate = node;
    let conflict: number | undefined;
    for (let attempt = 0; ; attempt++) {
      if (node.spec.configTranslation || !candidate.runtime.initialized)
        candidate = await assignPortsToNode(candidate, conflict);
      try {
        candidate = await runInitCommandStage(candidate, image.id);
        if (!candidate.runtime.initialized) {
          candidate.runtime.initialized = true;
          candidate.runtime.portsAssigned = true;
          storeUpdateNode(candidate);
        }
        const containerId = await runtime.run(
          buildRunSpec(
            candidate,
            getNodeNetwork(candidate),
            checkpoint?.directory,
            image.id,
          ),
        );
        checkpoint?.discardAfterStartup();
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
  } catch (error) {
    await checkpoint?.discard();
    throw error;
  }
};

// Resolve ownership before stopping, then use immutable IDs even if names change.
export const stopNodeContainer = async (node: Node) => {
  const runtime = getContainerRuntime();
  for (const id of await findContainerIds(node)) {
    await runtime.stop(id, { ignoreMissing: true });
  }
};
