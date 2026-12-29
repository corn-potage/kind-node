import { NodeStatus, isDockerNode } from '../common/node';
import { NOTIFICATIONS } from './consts/notifications';
import { assertNodeContainersRemoved } from './containers/containerOwnership';
import { removePackageNetwork } from './containers/nodeContainers';
import { forgetHistory } from './history/recorder';
import logger from './logger';
import { assertPlannedStorageAbsent } from './managedStorage';
import { assertOwnedStorageCanBeDeleted } from './nodeManager';
import { isNodeOperationPending, withNodeOperations } from './nodeOperations';
import { recoverPackageCreation } from './nodePackageManager';
import * as packages from './state/nodePackages';
import * as nodes from './state/nodes';
import { addNotification } from './state/notifications';
import {
  type JournalEntry,
  finishJournalEntry,
  getDamagedJournalScope,
  getJournalEntries,
  getJournalEntryForNode,
  matchesJournalResource,
} from './state/operationJournal';
import { removeSyncMilestones } from './state/syncMilestones';

const finishRemoval = async (
  entry: Extract<JournalEntry, { deleteStorage: boolean }>,
) => {
  if (entry.stage !== 'removing-records') {
    throw new Error(
      'Open the node removal dialog and review the storage paths before retrying.',
    );
  }
  const nodePackage =
    entry.kind === 'remove-package'
      ? packages.getNodePackage(entry.id)
      : undefined;
  const serviceIds = new Set(
    entry.resources
      .slice(entry.kind === 'remove-package' ? 1 : 0)
      .map(({ id }) => id),
  );
  if (
    (nodePackage &&
      (nodePackage.services.length !== serviceIds.size ||
        new Set(nodePackage.services.map(({ node }) => node.id)).size !==
          serviceIds.size ||
        nodePackage.services.some(({ node }) => !serviceIds.has(node.id)))) ||
    packages
      .getNodePackages()
      .some(
        (other) =>
          other.id !== nodePackage?.id &&
          other.services.some(({ node }) => serviceIds.has(node.id)),
      )
  ) {
    throw new Error('Package membership changed during removal.');
  }

  for (const resource of entry.resources) {
    const node = nodes.getNode(resource.id);
    const record = resource.id === nodePackage?.id ? nodePackage : node;
    if (!record) continue;
    if (!matchesJournalResource(record, resource))
      throw new Error('A node record changed during removal.');
    if (entry.deleteStorage) {
      await assertOwnedStorageCanBeDeleted(record);
      await assertPlannedStorageAbsent(resource.id, record.runtime.dataDir);
    }
    if (node && isDockerNode(node)) await assertNodeContainersRemoved(node);
  }

  for (const id of serviceIds) if (nodes.getNode(id)) nodes.removeNode(id);
  if (entry.kind === 'remove-package') {
    await removePackageNetwork(entry.id).catch((error) =>
      logger.error('Unable to remove package network', error),
    );
    if (nodePackage) packages.removeNodePackage(entry.id);
    removeSyncMilestones(entry.id);
  }
  finishJournalEntry(entry.id);
  forgetHistory(entry.resources.map(({ id }) => id));
};

export const recoverNodeOperations = async (isRuntimeReady: boolean) => {
  const damaged = getDamagedJournalScope();
  if (damaged.unknownScope || damaged.ids.length) {
    const affected = damaged.unknownScope
      ? 'The affected nodes could not be identified'
      : `Affected node IDs: ${damaged.ids.join(', ')}`;
    logger.error(
      `The node operation journal contains unreadable entries. ${affected}.`,
    );
    addNotification(NOTIFICATIONS.WARNING.NODE_OPERATION_JOURNAL_DAMAGED);
  }
  if (damaged.unknownScope) return;
  for (const entry of getJournalEntries()) {
    const ids = entry.resources.map(({ id }) => id);
    if (ids.some(isNodeOperationPending)) continue;
    await withNodeOperations(ids, async () => {
      const pending = getJournalEntryForNode(entry.id);
      if (!pending) return;
      try {
        switch (pending.kind) {
          case 'create-package':
            await recoverPackageCreation(
              pending,
              isRuntimeReady ? 'runtime-ready' : 'runtime-unavailable',
            );
            break;
          case 'remove-node':
          case 'remove-package':
            if (!isRuntimeReady)
              throw new Error(
                'Start Podman to verify the interrupted removal.',
              );
            await finishRemoval(pending);
            break;
          case 'update-client': {
            const node = nodes.getNode(pending.id);
            if (!node || !matchesJournalResource(node, pending.resources[0])) {
              throw new Error('The client record changed during the update.');
            }
            if (
              pending.stage === 'configured' &&
              !pending.restart &&
              node.spec.version === pending.targetVersion &&
              node.status === NodeStatus.stopped
            ) {
              finishJournalEntry(pending.id);
              break;
            }
            nodes.updateNode({ ...node, updateAvailable: true });
            throw new Error(
              'Review and retry the client update before restarting it.',
            );
          }
        }
      } catch (error) {
        const name =
          packages.getNodePackage(entry.id)?.spec.displayName ??
          nodes.getNode(entry.id)?.spec.displayName ??
          pending.resources[0]?.dataDir ??
          entry.id;
        const message = error instanceof Error ? error.message : String(error);
        logger.error(`Pending ${entry.kind} operation for ${name}: ${message}`);
        addNotification(
          NOTIFICATIONS.WARNING.NODE_OPERATION_PENDING,
          `${name}. ${message}`,
        );
      }
    });
  }
};
