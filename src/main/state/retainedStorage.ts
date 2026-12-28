import store from './store';
import { RETAINED_STORAGE_KEY, type RetainedStorage } from './storeMigrations';

export { RETAINED_STORAGE_KEY, type RetainedStorage };

/**
 * Storage folders whose node record is gone but whose data may still be on
 * disk, such as a package client whose record was lost before package
 * records stopped embedding copies of their clients. KindNode never
 * deletes these folders, and no other node's storage may overlap them.
 */
const isRetainedStorage = (value: unknown): value is RetainedStorage => {
  const entry = value as RetainedStorage;
  return (
    typeof entry?.id === 'string' &&
    typeof entry.dataDir === 'string' &&
    entry.dataDir.length > 0
  );
};

export const getRetainedStorage = (): RetainedStorage[] => {
  const entries = store.get(RETAINED_STORAGE_KEY);
  return Array.isArray(entries) ? entries.filter(isRetainedStorage) : [];
};

export const getRetainedStoragePaths = () =>
  getRetainedStorage().map(({ dataDir }) => dataDir);
