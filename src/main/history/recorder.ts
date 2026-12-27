import path from 'node:path';
import { app } from 'electron';
import type { PackageHealth, ResourceSample } from '../../common/health';
import { publish, subscribeRuntime } from '../health/runtime';
import logger from '../logger';
import {
  type HistoryStore,
  type SyncSample,
  createHistoryStore,
} from './timeSeries';

/**
 * Records resource and sync observations from the runtime state into the
 * bounded history file, and restores resource history on launch. Restored
 * samples are history only: current values come from this launch.
 */

const FLUSH_INTERVAL_MS = 60 * 1000;

let history: HistoryStore | undefined;
export const getHistory = () => {
  history ??= createHistoryStore(
    path.join(app.getPath('userData'), 'history', 'timeseries-v1.json'),
  );
  return history;
};

const flush = (store: HistoryStore) => {
  try {
    store.flush();
  } catch (error) {
    logger.error('Unable to save the resource and sync history', error);
  }
};

const persisted = ({ historical: _, ...sample }: ResourceSample) => sample;

export const toSyncSample = (health: PackageHealth): SyncSample | undefined => {
  const clients: SyncSample['clients'] = {};
  for (const client of Object.values(health.clients)) {
    const reading = client.reading;
    if (reading && client.available)
      clients[client.serviceId] = {
        current: reading.current,
        target: reading.target,
      };
  }
  if (!Object.keys(clients).length) return undefined;
  return { at: health.observedAt, status: health.syncStatus, clients };
};

/** Starts recording. The returned function stops and saves what is left. */
export const startHistoryRecording = (store = getHistory()) => {
  for (const id of store.resources.ids()) {
    publish({ kind: 'resourceHistory', id, value: store.resources.get(id) });
  }
  const unsubscribe = subscribeRuntime((change) => {
    // Removals from the runtime state also happen when monitoring stops,
    // so history is only forgotten when a node is removed (forgetHistory).
    if (change.kind === 'resources' && change.value) {
      store.resources.append(change.id, persisted(change.value));
    } else if (change.kind === 'health' && change.value) {
      const sample = toSyncSample(change.value);
      if (sample) store.sync.append(change.id, sample);
    }
  });
  const timer = setInterval(() => flush(store), FLUSH_INTERVAL_MS);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    unsubscribe();
    flush(store);
  };
};

/** Forgets the history of removed nodes and packages. */
export const forgetHistory = (ids: string[]) => {
  const store = getHistory();
  for (const id of ids) {
    store.resources.remove(id);
    store.sync.remove(id);
  }
};

/** Sync progress of a package, newest first. */
export const getSyncHistory = (packageId: string) =>
  getHistory().sync.get(packageId);
