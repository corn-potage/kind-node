import {
  type PackageHealth,
  type SyncMilestone,
  syncMilestoneKey,
} from '../../common/health';
import { getRuntime, publish } from '../health/runtime';
import store from './store';

/**
 * Whether each package has finished its first sync, per network. The UI
 * uses it to tell a first sync from catching up. Kept in the saved state
 * because it is a durable fact, written only when it changes.
 */
const KEY = 'syncMilestonesV1';

const isMilestone = (value: unknown): value is SyncMilestone =>
  value === 'initial' || value === 'synced';

const read = (): Record<string, SyncMilestone> => {
  const saved = store.get(KEY);
  if (!saved || typeof saved !== 'object') return {};
  return Object.fromEntries(
    Object.entries(saved).filter(([, value]) => isMilestone(value)),
  ) as Record<string, SyncMilestone>;
};

/** Publishes the saved milestones to the runtime state. */
export const restoreSyncMilestones = () => {
  for (const [key, value] of Object.entries(read())) {
    if (getRuntime().sync[key] !== value)
      publish({ kind: 'sync', id: key, value });
  }
};

/** Records a milestone. A synced package never goes back to initial. */
export const recordSyncMilestone = (
  packageId: string,
  network: string,
  milestone: SyncMilestone,
) => {
  const key = syncMilestoneKey(packageId, network);
  const saved = read();
  if (saved[key] === milestone || saved[key] === 'synced') return;
  store.set(KEY, { ...saved, [key]: milestone });
  publish({ kind: 'sync', id: key, value: milestone });
};

/** Records that a package finished syncing, the first time it reports so. */
export const noteSyncStatus = (health: PackageHealth) => {
  if (health.syncStatus === 'synced')
    recordSyncMilestone(health.packageId, health.network, 'synced');
};

export const removeSyncMilestones = (packageId: string) => {
  const saved = read();
  const removed = Object.keys(saved).filter((key) =>
    key.startsWith(`${packageId}:`),
  );
  if (!removed.length) return;
  for (const key of removed) delete saved[key];
  store.set(KEY, saved);
  for (const key of removed) publish({ kind: 'sync', id: key });
};

const ID = /^[\w-]{1,128}$/u;
const NETWORK = /^[\w -]{1,64}$/u;

/**
 * Imports milestones that older versions kept in the window's local
 * storage, as `sync:<packageId>:<network>` entries. Returns the keys it
 * accepted, which the window can then delete.
 */
export const importLegacySyncMilestones = (
  entries: unknown,
  isKnownPackage: (packageId: string) => boolean,
) => {
  if (!Array.isArray(entries) || entries.length > 1000) {
    throw new Error('Invalid sync history.');
  }
  const accepted: string[] = [];
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [legacyKey, value] = entry;
    if (typeof legacyKey !== 'string' || !isMilestone(value)) continue;
    const [prefix, packageId, network, ...rest] = legacyKey.split(':');
    if (
      prefix !== 'sync' ||
      rest.length ||
      !ID.test(packageId ?? '') ||
      !NETWORK.test(network ?? '')
    )
      continue;
    accepted.push(legacyKey);
    if (isKnownPackage(packageId))
      recordSyncMilestone(packageId, network, value);
  }
  return accepted;
};
