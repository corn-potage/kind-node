import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  type ResourceSample,
  applyRuntimeChange,
  currentSample,
  emptyRuntime,
} from '../../common/health';
import {
  RESOURCE_RETENTION,
  SYNC_RETENTION,
  createHistoryStore,
  createTimeSeries,
} from '../../main/history/timeSeries';
import { test } from './fixtures/backend';

vi.mock('electron', () => ({ app: { getPath: vi.fn() } }));
vi.mock('../../main/logger', () => ({ default: { error: vi.fn() } }));
vi.mock('../../main/state/store', async () =>
  (await import('../fixtures/memoryStore')).memoryStoreModule(),
);

const minute = 60 * 1000;
const now = Date.parse('2026-12-27T12:00:00Z');

describe('bounded time series', () => {
  it('keeps one sample per interval, within retention and the limit', () => {
    const changed = vi.fn();
    const series = createTimeSeries<{ at: number }>(
      { retentionMs: 10 * minute, minIntervalMs: minute, maxSamples: 3 },
      changed,
      () => now,
    );

    expect(series.append('a', { at: now - 5 * minute })).toBe(true);
    // Within a minute of the last kept sample.
    expect(series.append('a', { at: now - 5 * minute + 1000 })).toBe(false);
    series.append('a', { at: now - 3 * minute });
    series.append('a', { at: now - 2 * minute });
    series.append('a', { at: now });

    expect(series.get('a').map(({ at }) => at)).toEqual([
      now,
      now - 2 * minute,
      now - 3 * minute,
    ]);
    expect(changed).toHaveBeenCalledTimes(4);
  });

  it('drops samples older than the retention', () => {
    const series = createTimeSeries<{ at: number }>(
      RESOURCE_RETENTION,
      () => {},
      () => now,
      { a: [{ at: now - RESOURCE_RETENTION.retentionMs - 1 }, { at: now }] },
    );
    expect(series.get('a')).toEqual([{ at: now }]);
  });

  it('merges imported samples without duplicates', () => {
    const series = createTimeSeries<{ at: number; disk?: number }>(
      RESOURCE_RETENTION,
      () => {},
      () => now,
    );
    series.append('a', { at: now, disk: 2 });
    series.merge('a', [
      { at: now, disk: 1 },
      { at: now - 10 * minute, disk: 1 },
    ]);
    expect(series.get('a')).toEqual([
      { at: now, disk: 2 },
      { at: now - 10 * minute, disk: 1 },
    ]);
  });

  it('has explicit limits for resources and sync progress', () => {
    expect(RESOURCE_RETENTION).toEqual({
      retentionMs: 24 * 60 * minute,
      minIntervalMs: minute,
      maxSamples: 1440,
    });
    expect(SYNC_RETENTION.maxSamples).toBe(
      SYNC_RETENTION.retentionMs / SYNC_RETENTION.minIntervalMs,
    );
  });
});

describe('history file', () => {
  test('writes only on flush, and reads back what it wrote', async ({
    storage,
  }) => {
    const file = join(storage.userData, 'history', 'timeseries-v1.json');
    const history = createHistoryStore(file, () => now);
    history.resources.append('geth', { at: now - minute, cpu: 5, disk: 100 });
    history.sync.append('pkg', {
      at: now - minute,
      status: 'syncing',
      clients: { executionClient: { current: 10, target: 20 } },
    });
    expect(readdirSync(storage.userData)).toEqual([]);

    history.flush();
    expect(history.isDirty()).toBe(false);
    const reopened = createHistoryStore(file, () => now);
    expect(reopened.resources.get('geth')).toEqual([
      { at: now - minute, cpu: 5, disk: 100 },
    ]);
    expect(reopened.sync.get('pkg')[0].clients.executionClient).toEqual({
      current: 10,
      target: 20,
    });
  });

  test('sets an unreadable file aside and starts empty', async ({
    storage,
  }) => {
    const file = join(storage.userData, 'timeseries-v1.json');
    writeFileSync(file, '{"version": 1, "resources": ');
    const history = createHistoryStore(file, () => now);

    expect(history.resources.ids()).toEqual([]);
    expect(readdirSync(storage.userData)).toEqual([
      `timeseries-v1.json.unreadable-${now}`,
    ]);
    history.resources.append('geth', { at: now });
    history.flush();
    expect(JSON.parse(readFileSync(file, 'utf8')).resources.geth).toEqual([
      { at: now },
    ]);
  });

  test('skips malformed samples', async ({ storage }) => {
    const file = join(storage.userData, 'timeseries-v1.json');
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        resources: { geth: [{ at: now, cpu: 'high' }, { at: now - minute }] },
      }),
    );
    expect(createHistoryStore(file, () => now).resources.get('geth')).toEqual([
      { at: now - minute },
    ]);
  });
});

describe('runtime resource history', () => {
  const sample = (at: number, extra: Partial<ResourceSample> = {}) => ({
    at,
    ...extra,
  });

  it('shows restored samples as history only', () => {
    const state = emptyRuntime();
    applyRuntimeChange(state, {
      kind: 'resourceHistory',
      id: 'geth',
      value: [sample(now - minute, { disk: 10 })],
    });
    expect(state.resources.geth).toEqual([
      { at: now - minute, disk: 10, historical: true },
    ]);
    expect(currentSample(state.resources.geth)).toBeUndefined();

    applyRuntimeChange(state, {
      kind: 'resources',
      id: 'geth',
      value: sample(now, { disk: 11 }),
    });
    expect(currentSample(state.resources.geth)).toEqual({ at: now, disk: 11 });
    expect(state.resources.geth).toHaveLength(2);
  });

  it('retires samples when the client changes, and removes them with it', () => {
    const state = emptyRuntime();
    applyRuntimeChange(state, {
      kind: 'resources',
      id: 'geth',
      value: sample(now, { oom: true }),
    });
    applyRuntimeChange(state, { kind: 'resources', id: 'geth' });
    expect(currentSample(state.resources.geth)).toBeUndefined();
    expect(state.resources.geth).toEqual([
      { at: now, oom: true, historical: true },
    ]);

    applyRuntimeChange(state, { kind: 'resourceHistory', id: 'geth' });
    expect(state.resources.geth).toBeUndefined();
  });
});

describe('recording', () => {
  test('restores history on launch and records new samples', async ({
    storage,
  }) => {
    const { startHistoryRecording } = await import(
      '../../main/history/recorder'
    );
    const { getRuntime, publish } = await import('../../main/health/runtime');
    const file = join(storage.userData, 'timeseries-v1.json');
    const saved = createHistoryStore(file, () => Date.now());
    saved.resources.append('geth', { at: Date.now() - 2 * minute, disk: 9 });
    saved.flush();

    const history = createHistoryStore(file);
    const stop = startHistoryRecording(history);
    expect(getRuntime().resources.geth?.[0]).toMatchObject({
      disk: 9,
      historical: true,
    });
    publish({
      kind: 'resources',
      id: 'geth',
      value: { at: Date.now(), disk: 10 },
    });
    publish({
      kind: 'health',
      id: 'pkg',
      value: {
        packageId: 'pkg',
        network: 'Mainnet',
        observedAt: Date.now(),
        status: 'syncing',
        syncStatus: 'syncing',
        issues: [],
        clients: {
          el: {
            nodeId: 'el',
            serviceId: 'executionClient',
            containerStatus: 'running' as never,
            available: true,
            status: 'syncing',
            syncStatus: 'syncing',
            issues: [],
            reading: {
              observedAt: Date.now(),
              chainId: 1,
              peers: 5,
              current: 100,
              target: 200,
              syncing: true,
            },
          },
        },
      },
    });
    stop();

    const reopened = createHistoryStore(file);
    expect(reopened.resources.get('geth').map(({ disk }) => disk)).toEqual([
      10, 9,
    ]);
    expect(reopened.resources.get('geth')[0]).not.toHaveProperty('historical');
    expect(reopened.sync.get('pkg')[0].clients).toEqual({
      executionClient: { current: 100, target: 200 },
    });
  });
});

describe('sync milestones', () => {
  it('moves milestones out of local storage once', async () => {
    const { importLegacySyncMilestones, recordSyncMilestone } = await import(
      '../../main/state/syncMilestones'
    );
    const { getRuntime } = await import('../../main/health/runtime');
    recordSyncMilestone('known', 'Hoodi', 'synced');

    const accepted = importLegacySyncMilestones(
      [
        ['sync:known:Mainnet', 'initial'],
        ['sync:known:Hoodi', 'initial'],
        ['sync:gone:Mainnet', 'synced'],
        ['sync:known:Mainnet:dismissed', 'synced'],
        ['sync:known:Sepolia', 'maybe'],
      ],
      (id) => id === 'known',
    );

    expect(accepted).toEqual([
      'sync:known:Mainnet',
      'sync:known:Hoodi',
      'sync:gone:Mainnet',
    ]);
    expect(getRuntime().sync).toMatchObject({
      'known:Mainnet': 'initial',
      // A synced package never goes back to its first sync.
      'known:Hoodi': 'synced',
    });
    expect(getRuntime().sync).not.toHaveProperty('gone:Mainnet');
    expect(() => importLegacySyncMilestones('nope', () => true)).toThrow();
  });
});
