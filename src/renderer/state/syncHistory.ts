import { syncMilestoneKey } from '../../common/health';
import electron from '../electronGlobal';
import type { RootState } from './store';

/** Key of UI state about a package's sync, such as a dismissed notice. */
export const syncKey = (id: string, network: string) => `sync:${id}:${network}`;

/** Whether the package has finished its first sync on this network. */
export const selectSyncMilestone = (
  state: RootState,
  id: string | undefined,
  network: string | undefined,
) =>
  id && network
    ? (state.runtime.sync[syncMilestoneKey(id, network)] ?? null)
    : null;

/**
 * Older versions kept sync milestones in local storage. Hands them to the
 * main process once, then deletes the entries it accepted.
 */
export const migrateLegacySyncHistory = async () => {
  let entries: [string, string][];
  try {
    entries = Object.keys(localStorage)
      .filter((key) => /^sync:[^:]+:[^:]+$/u.test(key))
      .map((key) => [key, localStorage.getItem(key) ?? '']);
  } catch {
    return;
  }
  if (!entries.length) return;
  try {
    const accepted = await electron.importLegacySyncHistory(entries);
    for (const key of accepted) localStorage.removeItem(key);
  } catch (error) {
    console.error('Unable to move the sync history', error);
  }
};
