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
const fresh = (now: number, at: number) => now >= at && now - at <= 2 * cycleMs;
export type Progress = { height: number; since: number; lowSince?: number };
export type Observation = {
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
      if (now - started < 60000) client.status = 'connecting';
      else issues.push('rpcUnavailable');
      progress.delete(nodeId);
      continue;
    }
    const beacon = serviceId === 'consensusClient';
    if (!chain || data.chainId !== chain.id) issues.push('networkMismatch');
    if (data.executionOffline) issues.push('executionOffline');
    const prev = progress.get(nodeId);
    const sample: Progress = {
      height: data.current,
      since: prev && prev.height === data.current ? prev.since : now,
      lowSince: data.peers < 5 ? (prev?.lowSince ?? now) : undefined,
    };
    progress.set(nodeId, sample);
    if (sample.lowSince !== undefined && now - sample.lowSince >= 5 * 60_000)
      issues.push('lowPeers');
    const seconds = now / 1000;
    const slotTime =
      beacon && chain ? chain.genesis + 12 * data.current : undefined;
    if (data.timestamp > seconds + 12 || slotTime > seconds + 12)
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
    if (issues.includes('stalled')) client.status = 'stalled';
    else if (issues.length) client.status = 'degraded';
    else if (
      data.syncing ||
      data.optimistic ||
      data.distance > 1 ||
      data.target > data.current + 1
    )
      client.status = 'syncing';
    else if (
      recentHead &&
      data.peers > 0 &&
      (!beacon ||
        (data.optimistic === false &&
          data.executionOffline === false &&
          data.distance !== undefined))
    )
      client.status = 'synced';
    else if (data.peers === 0) client.status = 'connecting';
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
  const result: PackageHealth = {
    packageId,
    network,
    observedAt: now,
    status: 'unknown',
    clients,
    issues,
    referenceBlock,
  };
  const block = execution?.reading?.block;
  const payload = beacon?.reading?.block;
  if (
    pair.every((c) => c?.status === 'synced') &&
    (Math.abs(block - payload) > 2 || referenceBlock > block + 5)
  )
    issues.push('divergentHeads');
  if (issues.includes('stalled')) result.status = 'stalled';
  else if (issues.length) result.status = 'degraded';
  else if (pair.some((c) => c?.status === 'connecting'))
    result.status = 'connecting';
  else if (pair.every((c) => c?.status === 'synced')) result.status = 'synced';
  else if (
    pair.every((c) => c?.available) &&
    pair.some((c) => c.status === 'syncing')
  )
    result.status = 'syncing';
  return result;
};
