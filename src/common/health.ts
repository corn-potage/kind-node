import type { NodeStatus } from './node';

export type SyncStatus = 'connecting' | 'syncing' | 'synced' | 'unknown';

export type HealthStatus =
  | 'connecting'
  | 'syncing'
  | 'synced'
  | 'stalled'
  | 'degraded'
  | 'unknown';
export type HealthIssue =
  | 'rpcUnavailable'
  | 'networkMismatch'
  | 'executionOffline'
  | 'lowPeers'
  | 'lowDisk'
  | 'lowMemory'
  | 'oom'
  | 'stalled'
  | 'divergentHeads'
  | 'clockSkew';
export type Reading = {
  observedAt: number;
  chainId: number;
  peers: number;
  version?: string;
  current: number;
  target: number;
  syncing: boolean;
  // Execution head, or the execution payload of the beacon head.
  block?: number;
  timestamp?: number;
  optimistic?: boolean;
  executionOffline?: boolean;
  distance?: number;
};
export type ClientHealth = {
  nodeId: string;
  serviceId: string;
  containerStatus: NodeStatus;
  available: boolean;
  reading?: Reading;
  status: HealthStatus;
  syncStatus: SyncStatus;
  issues: HealthIssue[];
};
export type PackageHealth = {
  packageId: string;
  network: string;
  observedAt: number;
  status: HealthStatus;
  syncStatus: SyncStatus;
  issues: HealthIssue[];
  clients: Record<string, ClientHealth>;
  referenceBlock?: number;
};
export type ResourceSample = {
  at: number;
  cpu?: number;
  memory?: number;
  disk?: number;
  freeDisk?: number;
  totalDisk?: number;
  oom?: boolean;
  /**
   * Observed before the client's current run or before this launch. Shown
   * in history charts, never as a current value.
   */
  historical?: boolean;
};
/** Whether a package has ever finished syncing, for UI guidance. */
export type SyncMilestone = 'initial' | 'synced';
export type RuntimeState = {
  // Package (or standalone node) ID to the client being installed and verified.
  updates: Record<string, string>;
  packages: Record<string, PackageHealth>;
  // Newest first.
  resources: Record<string, ResourceSample[]>;
  // Keyed by syncMilestoneKey(packageId, network).
  sync: Record<string, SyncMilestone>;
};
export type RuntimeChange =
  | { kind: 'update'; id: string; value?: string }
  | { kind: 'health'; id: string; value?: PackageHealth }
  /** A new sample, or none: the client changed and earlier samples are history. */
  | { kind: 'resources'; id: string; value?: ResourceSample }
  /** Restored history, or none: the node is gone. */
  | { kind: 'resourceHistory'; id: string; value?: ResourceSample[] }
  | { kind: 'sync'; id: string; value?: SyncMilestone };

export const historyLimit = 24 * 60 * 4;
export const resourceRetentionMs = 24 * 60 * 60 * 1000;
export const emptyRuntime = (): RuntimeState => ({
  updates: {},
  packages: {},
  resources: {},
  sync: {},
});

export const syncMilestoneKey = (packageId: string, network: string) =>
  `${packageId}:${network}`;

/** The latest sample of the client's current run, if there is one. */
export const currentSample = (samples: ResourceSample[] | undefined) => {
  const latest = samples?.[0];
  return latest && !latest.historical ? latest : undefined;
};

const asHistory = (sample: ResourceSample): ResourceSample =>
  sample.historical ? sample : { ...sample, historical: true };
export const applyRuntimeChange = (
  state: RuntimeState,
  change: RuntimeChange,
) => {
  const { id, value, kind } = change;
  if (kind === 'update') {
    if (value) state.updates[id] = value;
    else delete state.updates[id];
  } else if (kind === 'health') {
    if (value) state.packages[id] = value;
    else delete state.packages[id];
  } else if (kind === 'sync') {
    if (value) state.sync[id] = value;
    else delete state.sync[id];
  } else if (kind === 'resourceHistory') {
    if (!value) {
      delete state.resources[id];
      return;
    }
    const byTime = new Map<number, ResourceSample>();
    for (const sample of value) byTime.set(sample.at, asHistory(sample));
    // Samples observed during this launch replace restored ones.
    for (const sample of state.resources[id] ?? [])
      byTime.set(sample.at, sample);
    const merged = [...byTime.values()].sort((a, b) => b.at - a.at);
    const newest = merged[0]?.at ?? 0;
    state.resources[id] = merged
      .filter((sample) => sample.at > newest - resourceRetentionMs)
      .slice(0, historyLimit);
  } else if (value) {
    const history = state.resources[id] ?? [];
    state.resources[id] = [
      value,
      ...history.filter(
        (sample) =>
          sample.at < value.at && sample.at > value.at - resourceRetentionMs,
      ),
    ].slice(0, historyLimit);
  } else if (state.resources[id]) {
    state.resources[id] = state.resources[id].map(asHistory);
  }
};

// A missing measurement must not turn a partial sum into a package total.
export const totalDiskUsage = (sizes: (number | undefined)[]) => {
  if (!sizes.length) return undefined;
  let total = 0;
  for (const size of sizes) {
    if (size === undefined || !Number.isFinite(size)) return undefined;
    total += size;
  }
  return total;
};
