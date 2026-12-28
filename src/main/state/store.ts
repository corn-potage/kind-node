import Store from 'electron-store';
import { getHistory } from '../history/recorder';
import {
  STORE_MIGRATIONS,
  type StoreData,
  type StoreMigrationResult,
  runStoreMigrations,
} from './storeMigrations';

const store = new Store<StoreData>();

// Before any module reads the saved state or watches it for changes.
const history = getHistory();
const migration = runStoreMigrations(store, STORE_MIGRATIONS, {
  now: Date.now(),
  importResourceHistory: (id, samples) => history.resources.merge(id, samples),
});
try {
  history.flush();
} catch (error) {
  console.error('Could not save the imported resource history.', error);
}
if (migration.status === 'migrated') {
  console.info(
    `Migrated saved state from version ${migration.from} to ${migration.to}. Backup: ${migration.backupPath}`,
  );
} else if (migration.status === 'failed') {
  console.error(
    `Could not migrate saved state from version ${migration.from}. It was left as it was.`,
    migration.error,
  );
}

/** The outcome of this launch's state migration. */
export const getStoreMigrationResult = (): StoreMigrationResult => migration;

/**
 * Deleting storage depends on complete, current records. Until the saved
 * state is migrated, KindNode only removes nodes with their data kept.
 */
export const assertStoreMigrated = () => {
  if (migration.status === 'failed') {
    throw new Error(
      'KindNode could not update its saved node records. Remove the node with Keep Node Data selected, or restart KindNode to try again.',
    );
  }
};

export const setIsStartOnLogin = (isStartOnLogin: boolean): void => {
  store.set('isStartOnLogin', isStartOnLogin);
};

export const getIsStartOnLogin = (): boolean => {
  return store.get('isStartOnLogin') as boolean;
};

export const watchIsStartOnLogin = (handler: () => void): void => {
  store.onDidChange('isStartOnLogin', handler);
};

export default store;
