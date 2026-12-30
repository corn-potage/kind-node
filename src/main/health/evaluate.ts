import type {
  ClientHealth,
  HealthIssue,
  PackageHealth,
  Reading,
  ResourceSample,
} from '../../common/health';
import { NodeStatus } from '../../common/node';
import { networks } from './rpc';

export const cycleMs = 15000;
const stallMs = 20 * 60_000;
const startupGraceMs = 60_000;
const fresh = (now: number, at: number) => now >= at && now - at <= 2 * cycleMs;
export type Progress = {
  height: number;
  snap?: number;
  block?: number;
  since: number;
  lowSince?: number;
  catchingUpAt?: number;
};
export type Observation = {
  snap?: number;
  serviceId: string;
  nodeId: string;
  containerStatus: NodeStatus;
  reading?: Reading;
  resource?: ResourceSample;
};

export const evaluate = (
  packageId: string,
  network: string,
  observations: Observation[],
  progress: Map<string, Progress>,
  started: number,
  now: number,
  referenceBlock?: number,
): PackageHealth => {
  const chain = networks.get(network);
  const clients: Record<string, ClientHealth> = {};
  for (const {
    nodeId,
    serviceId,
    snap,
    containerStatus,
    reading,
    resource,
  } of observations) {
    const issues: HealthIssue[] = [];
    const running = containerStatus === NodeStatus.running;
    const data =
      running && reading && fresh(now, reading.observedAt)
        ? reading
        : undefined;
    const client: ClientHealth = {
      nodeId,
      serviceId,
      containerStatus,
      available: !!data,
      reading: data,
      status: 'unknown',
      syncStatus: 'unknown',
      issues,
    };
    clients[nodeId] = client;
    if (resource?.oom && !running) issues.push('oom');
    if (!running) continue;
    if (
      resource &&
      now - resource.at < 120000 &&
      resource.freeDisk !== undefined &&
      resource.freeDisk < 40
    )
      issues.push('lowDisk');
    if (!data) {
      if (now - started < startupGraceMs) client.syncStatus = 'connecting';
      else issues.push('rpcUnavailable');
      client.status = issues.length ? 'degraded' : client.syncStatus;
      progress.delete(nodeId);
      continue;
    }
    const beacon = serviceId === 'consensusClient';
    if (!chain || data.chainId !== chain.id) issues.push('networkMismatch');
    if (data.executionOffline) issues.push('executionOffline');
    const prev = progress.get(nodeId);
    const snapAdvanced =
      snap !== undefined && prev?.snap !== undefined && snap > prev.snap;
    const blockAdvanced =
      data.block !== undefined &&
      prev?.block !== undefined &&
      data.block > prev.block;
    const advanced =
      !prev || prev.height !== data.current || snapAdvanced || blockAdvanced;
    const sample: Progress = {
      height: data.current,
      snap: snap ?? prev?.snap,
      block: data.block ?? prev?.block,
      since: advanced ? now : prev.since,
      lowSince: data.peers < 5 ? (prev?.lowSince ?? now) : undefined,
    };
    progress.set(nodeId, sample);
    if (sample.lowSince !== undefined && now - sample.lowSince >= 5 * 60_000)
      issues.push('lowPeers');
    const seconds = now / 1000;
    const slotTime =
      beacon && chain ? chain.genesis + 12 * data.current : undefined;
    if (
      (data.timestamp !== undefined && data.timestamp > seconds + 12) ||
      (slotTime !== undefined && slotTime > seconds + 12)
    )
      issues.push('clockSkew');
    const recentHead =
      data.block > 0 &&
      data.timestamp > 0 &&
      seconds - data.timestamp <= 90 &&
      (!beacon ||
        (slotTime !== undefined &&
          Math.abs(seconds - slotTime) <= 90 &&
          Math.abs(data.timestamp - slotTime) <= 12));
    if (now - sample.since >= stallMs && !recentHead) issues.push('stalled');
    const validNetwork =
      !issues.includes('networkMismatch') && !issues.includes('clockSkew');
    // Some clients report is_syncing=false while their local head is still
    // catching up. A genuinely advancing, old head is evidence of progress.
    if (
      validNetwork &&
      prev &&
      data.timestamp !== undefined &&
      data.timestamp > 0 &&
      seconds - data.timestamp > 90 &&
      data.current >= prev.height
    ) {
      // Retain fresh evidence between polls while the old head catches up.
      sample.catchingUpAt =
        data.current > prev.height || blockAdvanced || snapAdvanced
          ? now
          : prev.catchingUpAt;
    }
    const catchingUp =
      sample.catchingUpAt !== undefined && now - sample.catchingUpAt < stallMs;
    if (
      validNetwork &&
      !issues.includes('stalled') &&
      (data.syncing ||
        catchingUp ||
        data.optimistic ||
        data.distance > 1 ||
        data.target > data.current + 1)
    )
      client.syncStatus = 'syncing';
    else if (
      validNetwork &&
      recentHead &&
      data.peers > 0 &&
      (!beacon ||
        (data.optimistic === false &&
          data.executionOffline === false &&
          data.distance !== undefined))
    )
      client.syncStatus = 'synced';
    else if (
      validNetwork &&
      (data.peers === 0 || now - started < startupGraceMs)
    )
      client.syncStatus = 'connecting';
    if (issues.includes('stalled')) client.status = 'stalled';
    else if (issues.length) client.status = 'degraded';
    else client.status = client.syncStatus;
  }
  const all = Object.values(clients);
  const issues = [...new Set(all.flatMap((client) => client.issues))];
  const totalMemory = observations.reduce(
    (total, { resource, containerStatus }) =>
      total +
      (containerStatus === NodeStatus.running &&
      resource &&
      now - resource.at < 120000
        ? (resource.memory ?? 0)
        : 0),
    0,
  );
  if (totalMemory >= 95) issues.push('lowMemory');
  const execution = all.find((c) => c.serviceId === 'executionClient');
  const beacon = all.find((c) => c.serviceId === 'consensusClient');
  const pair = [execution, beacon];
  const standalone = all.length === 1 && all[0].nodeId === packageId;
  const result: PackageHealth = {
    packageId,
    network,
    observedAt: now,
    status: 'unknown',
    syncStatus: 'unknown',
    clients,
    issues,
    referenceBlock,
  };
  const block = execution?.reading?.block;
  const payload = beacon?.reading?.block;
  if (
    pair.every((c) => c?.syncStatus === 'synced') &&
    block !== undefined &&
    payload !== undefined &&
    (Math.abs(block - payload) > 2 ||
      (referenceBlock !== undefined && referenceBlock > block + 5))
  )
    issues.push('divergentHeads');
  if (
    pair.every((c) => c?.syncStatus === 'synced') &&
    !issues.includes('divergentHeads')
  )
    result.syncStatus = 'synced';
  else if (
    pair.every((c) => c?.containerStatus === NodeStatus.running) &&
    !issues.includes('stalled') &&
    !issues.includes('networkMismatch') &&
    !issues.includes('clockSkew') &&
    pair.some((c) => c?.syncStatus === 'syncing')
  )
    // If one client is demonstrably syncing, keep that progress visible even
    // while its sibling waits for RPC. Health issues are still shown below.
    result.syncStatus = 'syncing';
  else if (pair.some((c) => c?.syncStatus === 'connecting'))
    result.syncStatus = 'connecting';
  if (standalone) result.syncStatus = all[0].syncStatus;
  if (issues.includes('stalled')) result.status = 'stalled';
  else if (issues.length) result.status = 'degraded';
  else result.status = result.syncStatus;
  return result;
};
