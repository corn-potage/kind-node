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
};
export type RuntimeState = {
  // Package (or standalone node) ID to the client being installed and verified.
  updates: Record<string, string>;
  packages: Record<string, PackageHealth>;
  resources: Record<string, ResourceSample[]>;
};
export type RuntimeChange =
  | { kind: 'update'; id: string; value?: string }
  | { kind: 'health'; id: string; value?: PackageHealth }
  | { kind: 'resources'; id: string; value?: ResourceSample };

export const historyLimit = 24 * 60 * 4;
export const emptyRuntime = (): RuntimeState => ({
  updates: {},
  packages: {},
  resources: {},
});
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
  } else if (value) {
    const history = state.resources[id] ?? [];
    state.resources[id] = [
      value,
      ...history.filter(
        (sample) => sample.at < value.at && sample.at > value.at - 86400000,
      ),
    ].slice(0, historyLimit);
  } else delete state.resources[id];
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
