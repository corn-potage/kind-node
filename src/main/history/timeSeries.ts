import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import type { ResourceSample, SyncStatus } from '../../common/health';

/**
 * Bounded history of observations, kept apart from the app's saved state
 * (config.json) so that frequent samples never rewrite durable records.
 *
 * Every series has an explicit retention: samples older than `retentionMs`
 * are dropped, at most one sample is kept per `minIntervalMs`, and a series
 * never holds more than `maxSamples`. Writes are batched: changes stay in
 * memory until `flush`, which writes the whole file atomically.
 */

export type RetentionPolicy = {
  retentionMs: number;
  minIntervalMs: number;
  maxSamples: number;
};

type Timed = { at: number };

/** One sample a minute for a day, matching the charts' 24 hours. */
export const RESOURCE_RETENTION: RetentionPolicy = {
  retentionMs: 24 * 60 * 60 * 1000,
  minIntervalMs: 60 * 1000,
  maxSamples: 24 * 60,
};

/** One sample every five minutes for a week. */
export const SYNC_RETENTION: RetentionPolicy = {
  retentionMs: 7 * 24 * 60 * 60 * 1000,
  minIntervalMs: 5 * 60 * 1000,
  maxSamples: 7 * 24 * 12,
};

export type SyncProgress = { current: number; target: number };
export type SyncSample = {
  at: number;
  status: SyncStatus;
  /** Progress by package service ID, such as executionClient. */
  clients: Record<string, SyncProgress>;
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isResourceSample = (value: unknown): value is ResourceSample =>
  isRecord(value) &&
  isFiniteNumber(value.at) &&
  ['cpu', 'memory', 'disk', 'freeDisk', 'totalDisk'].every(
    (key) => value[key] === undefined || isFiniteNumber(value[key]),
  ) &&
  (value.oom === undefined || typeof value.oom === 'boolean');

export const isSyncSample = (value: unknown): value is SyncSample =>
  isRecord(value) &&
  isFiniteNumber(value.at) &&
  ['connecting', 'syncing', 'synced', 'unknown'].includes(
    value.status as string,
  ) &&
  isRecord(value.clients) &&
  Object.values(value.clients).every(
    (progress) =>
      isRecord(progress) &&
      isFiniteNumber(progress.current) &&
      isFiniteNumber(progress.target),
  );

export type TimeSeries<T extends Timed> = {
  ids: () => string[];
  /** Newest first. */
  get: (id: string) => T[];
  /** Adds a sample unless one was kept less than minIntervalMs earlier. */
  append: (id: string, sample: T) => boolean;
  /** Adds older samples, such as imported records, skipping duplicates. */
  merge: (id: string, samples: T[]) => void;
  remove: (id: string) => void;
  toJSON: () => Record<string, T[]>;
};

export const createTimeSeries = <T extends Timed>(
  policy: RetentionPolicy,
  onChange: () => void,
  now: () => number,
  initial: Record<string, T[]> = {},
): TimeSeries<T> => {
  const series = new Map<string, T[]>();
  const bound = (samples: T[]) => {
    const cutoff = now() - policy.retentionMs;
    const kept: T[] = [];
    for (const sample of [...samples].sort((a, b) => b.at - a.at)) {
      if (sample.at <= cutoff || sample.at > now() + policy.minIntervalMs)
        continue;
      const previous = kept.at(-1);
      if (previous && previous.at - sample.at < policy.minIntervalMs) continue;
      kept.push(sample);
      if (kept.length === policy.maxSamples) break;
    }
    return kept;
  };
  for (const [id, samples] of Object.entries(initial)) {
    const kept = bound(samples);
    if (kept.length) series.set(id, kept);
  }
  return {
    ids: () => [...series.keys()],
    get: (id) => [...(series.get(id) ?? [])],
    append: (id, sample) => {
      const samples = series.get(id) ?? [];
      const latest = samples[0];
      if (latest && sample.at - latest.at < policy.minIntervalMs) return false;
      series.set(id, bound([sample, ...samples]));
      onChange();
      return true;
    },
    merge: (id, samples) => {
      const existing = series.get(id) ?? [];
      const times = new Set(existing.map(({ at }) => at));
      const added = samples.filter(({ at }) => !times.has(at));
      if (!added.length) return;
      const kept = bound([...existing, ...added]);
      if (kept.length) series.set(id, kept);
      else series.delete(id);
      onChange();
    },
    remove: (id) => {
      if (series.delete(id)) onChange();
    },
    toJSON: () =>
      Object.fromEntries(
        [...series].map(([id, samples]) => [id, bound(samples)]),
      ),
  };
};

const FILE_VERSION = 1;

type HistoryFile = {
  version: number;
  resources?: Record<string, unknown[]>;
  sync?: Record<string, unknown[]>;
};

const readSeries = <T>(
  value: unknown,
  isSample: (sample: unknown) => sample is T,
) =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).map(([id, samples]) => [
          id,
          Array.isArray(samples) ? samples.filter(isSample) : [],
        ]),
      )
    : {};

const writeAtomically = (file: string, contents: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  const fd = openSync(temporary, 'w', 0o600);
  try {
    writeSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, file);
};

export type HistoryStore = ReturnType<typeof createHistoryStore>;

/**
 * Resource samples by node ID and sync progress by package ID, in one file.
 * An unreadable file is set aside rather than overwritten.
 */
export const createHistoryStore = (file: string, now = Date.now) => {
  let dirty = false;
  const changed = () => {
    dirty = true;
  };
  let data: HistoryFile = { version: FILE_VERSION };
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isRecord(parsed) || parsed.version !== FILE_VERSION)
      throw new Error('Unknown history format');
    data = parsed as HistoryFile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      try {
        renameSync(file, `${file}.unreadable-${now()}`);
      } catch {
        // Nothing to keep.
      }
    }
  }
  const resources = createTimeSeries<ResourceSample>(
    RESOURCE_RETENTION,
    changed,
    now,
    readSeries(data.resources, isResourceSample),
  );
  const sync = createTimeSeries<SyncSample>(
    SYNC_RETENTION,
    changed,
    now,
    readSeries(data.sync, isSyncSample),
  );
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    try {
      writeAtomically(
        file,
        JSON.stringify({
          version: FILE_VERSION,
          resources: resources.toJSON(),
          sync: sync.toJSON(),
        }),
      );
    } catch (error) {
      dirty = true;
      throw error;
    }
  };
  return {
    resources,
    sync,
    flush,
    isDirty: () => dirty,
  };
};
