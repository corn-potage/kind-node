import {
  formatVersion,
  isSameVersion,
  newerVersion,
  parseClientVersion,
} from '../common/dataCompatibility';
import type Node from '../common/node';
import { type ClientUpgrade, NodeStoppedBy } from '../common/node';

/**
 * Decisions for a client whose new version failed its checks. KindNode goes
 * back to the previous version only when it can safely open the current
 * data. Otherwise it keeps the data and the new version, stops the client
 * and tells the person how to repair it.
 */

type Side = ClientUpgrade['from'] | ClientUpgrade['to'];

export const describeVersion = (
  side: Side,
  fallback = 'the previous version',
) => {
  const version = parseClientVersion(side.version);
  return version ? formatVersion(version) : fallback;
};

export type RollbackDecision = { safe: boolean; reason: string };

export const assessRollback = (upgrade: ClientUpgrade): RollbackDecision => {
  if (upgrade.rollbackBlocked)
    return {
      safe: false,
      reason: 'An earlier unverified version may have changed the data.',
    };
  if (upgrade.from.id && upgrade.from.id === upgrade.to.id)
    return { safe: true, reason: 'Only its settings changed.' };
  if (!upgrade.ran)
    return { safe: true, reason: 'The new version never opened the data.' };
  if (isSameVersion(upgrade.from.version, upgrade.to.version))
    return { safe: true, reason: 'Both images are the same client version.' };
  return {
    safe: false,
    reason: `${describeVersion(upgrade.to, 'the new version')} may already have updated the data, and KindNode can’t confirm that ${describeVersion(upgrade.from)} can still read it.`,
  };
};

/**
 * A new target must not make an unsafe rollback safe. Preserve this across
 * retries, including a tag that moves back to the original image.
 */
export const previousRunRisk = (upgrade?: ClientUpgrade) => ({
  ran: upgrade?.ran ?? false,
  rollbackBlocked: upgrade && !assessRollback(upgrade).safe,
});

/**
 * The client record with its previous version, settings and image restored.
 * `pinnedImageId` is the retained image to run, if it is still present.
 */
export const applyRollback = (
  node: Node,
  pinnedImageId: string | undefined,
): Node => {
  const { from } = node.runtime.upgrade;
  return {
    ...node,
    spec: from.spec ?? node.spec,
    config: from.configValuesMap
      ? { ...node.config, configValuesMap: from.configValuesMap }
      : node.config,
    // The update is still available, to retry later.
    updateAvailable: true,
    runtime: {
      ...node.runtime,
      upgrade: undefined,
      pendingHealthCheck: undefined,
      pinnedImageId,
      image: from.id
        ? {
            reference: from.reference ?? from.id,
            id: from.id,
            version: from.version,
          }
        : node.runtime.image,
    },
  };
};

export const rollbackMessage = (node: Node, cause: string) => {
  const { from, to } = node.runtime.upgrade;
  return `${node.spec.displayName} ${describeVersion(to, 'the new version')} didn’t pass its checks (${cause}). KindNode went back to ${describeVersion(from)}. Your data is kept.`;
};

/** Stops automatic restarts and explains the ways to repair the client. */
export const markNeedsRepair = (
  node: Node,
  cause: string,
  reason: string,
  now = Date.now(),
): Node => {
  const { to } = node.runtime.upgrade;
  const message = `${node.spec.displayName} ${describeVersion(to, 'the new version')} didn’t pass its checks (${cause}). ${reason} KindNode stopped it and kept its data. Start it to try again, open its logs to see why it failed, or remove it and add it again to sync from scratch.`;
  return {
    ...node,
    stoppedBy: NodeStoppedBy.user,
    lastError: { operation: 'start', message, timestampMs: now },
    runtime: {
      ...node.runtime,
      upgrade: {
        ...node.runtime.upgrade,
        failure: { message, timestampMs: now },
      },
    },
  };
};

/**
 * The client record once the new version passed its checks. A version the
 * client reported itself is more precise than an image label.
 */
export const completeUpgrade = (node: Node, reportedVersion?: string): Node => {
  const image = node.runtime.image;
  const version = parseClientVersion(reportedVersion)
    ? reportedVersion
    : image?.version;
  return {
    ...node,
    runtime: {
      ...node.runtime,
      upgrade: undefined,
      image: image && { ...image, version: image.version ?? version },
      dataVersion: newerVersion(node.runtime.dataVersion, version),
    },
  };
};

/** Whether a new version is waiting for its checks to pass. */
export const isUpgradeUnverified = (node: Node | undefined) =>
  !!node?.runtime.upgrade && !node.runtime.upgrade.failure;
