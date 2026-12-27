import type { PackageHealth } from '../../common/health';

export const syncKey = (id: string, network: string) => `sync:${id}:${network}`;

export const syncHistory = (id: string, network: string) => {
  try {
    return localStorage.getItem(syncKey(id, network));
  } catch {
    return null;
  }
};

const remember = (id: string, network: string, phase: 'initial' | 'synced') => {
  try {
    if (syncHistory(id, network) !== phase)
      localStorage.setItem(syncKey(id, network), phase);
  } catch {
    // UI guidance is optional when browser storage is unavailable.
  }
};

export const recordInitialSync = (id: string, network: string) =>
  remember(id, network, 'initial');

export const recordSync = (health?: PackageHealth) => {
  if (health?.syncStatus === 'synced')
    remember(health.packageId, health.network, 'synced');
};
