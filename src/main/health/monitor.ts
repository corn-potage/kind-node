import { currentSample } from '../../common/health';
import type Node from '../../common/node';
import { type NodePackage, NodeStatus } from '../../common/node';
import { getNetwork } from '../../common/nodeConfig';
import { type Progress, cycleMs, evaluate } from './evaluate';
import { createSnapSampler } from './nethermind';
import { publicHeight, readClient } from './rpc';
import { getRuntime, publish } from './runtime';

type Group = {
  key: string;
  controller: AbortController;
  progress: Map<string, Progress>;
  snap: Map<string, ReturnType<typeof createSnapSampler>>;
  started: number;
  busy: boolean;
};
type Service = { serviceId: string; nodeId: string; node?: Node };

export const createHealthMonitor = (
  read = readClient,
  reference = publicHeight,
) => {
  const groups = new Map<string, Group>();
  const identities = new Map<string, string>();
  // A sibling starting or stopping invalidates the package result, but the
  // unchanged client can still share its in-flight read for this cycle.
  const samples = new Map<
    string,
    {
      key: string;
      controller: AbortController;
      result: ReturnType<typeof readClient>;
    }
  >();
  const reconcile = (
    packages: NodePackage[],
    records: Node[],
    poll = false,
  ) => {
    const nodes = records.filter(
      (node) => node?.spec && node.runtime && node.config,
    );
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const seen = new Set<string>();
    const packaged = new Set<string>();
    for (const id of new Set([...identities.keys(), ...byId.keys()])) {
      const node = byId.get(id);
      const identity = JSON.stringify([
        node?.runtime.processIds,
        node?.runtime.dataDir,
        node?.status,
        node?.lastStartedTimestampMs,
      ]);
      const known = identities.get(id);
      if (!node) {
        // The node was removed, so its history goes with it.
        if (getRuntime().resources[id])
          publish({ kind: 'resourceHistory', id });
        identities.delete(id);
        continue;
      }
      // A new run or folder: earlier samples are history, not current values.
      if (
        known !== undefined &&
        known !== identity &&
        getRuntime().resources[id]
      )
        publish({ kind: 'resources', id });
      identities.set(id, identity);
    }
    const clientKeys = new Map(
      nodes.map((node) => [
        node.id,
        JSON.stringify([
          identities.get(node.id),
          node.spec.version,
          node.spec.rpcTranslation,
          node.config.configValuesMap,
          node.spec.configTranslation?.httpPort?.defaultValue,
        ]),
      ]),
    );
    for (const [id, sample] of samples) {
      if (sample.key === clientKeys.get(id)) continue;
      sample.controller.abort();
      samples.delete(id);
    }
    const requested = new Set<string>();
    const sampleClient = (node: Node) => {
      const id = node.id;
      const previous = samples.get(id);
      if (previous && (!poll || requested.has(id))) return previous.result;
      previous?.controller.abort();
      const controller = new AbortController();
      const result = read(node, controller.signal).catch(
        (): undefined => undefined,
      );
      samples.set(id, { key: clientKeys.get(id), controller, result });
      requested.add(id);
      return result;
    };
    const reconcileGroup = (
      id: string,
      network: string,
      services: Service[],
    ) => {
      seen.add(id);
      const key = JSON.stringify([
        network,
        ...services.map(({ serviceId, nodeId }) => [
          serviceId,
          nodeId,
          clientKeys.get(nodeId),
        ]),
      ]);
      let group = groups.get(id);
      if (group?.key !== key) {
        group?.controller.abort();
        group = {
          key,
          controller: new AbortController(),
          progress: new Map(),
          snap: new Map(),
          started: Date.now(),
          busy: false,
        };
        groups.set(id, group);
        publish({ kind: 'health', id });
      } else if (!poll || group.busy) return;
      const current = group;
      const { signal } = current.controller;
      const sample = async () => {
        const running = services.some(
          (s) => s.node?.status === NodeStatus.running,
        );
        const [observations, height] = await Promise.all([
          Promise.all(
            services.map(async ({ serviceId, nodeId, node }) => {
              const containerStatus = node?.status ?? NodeStatus.unknown;
              const reading =
                containerStatus === NodeStatus.running
                  ? await sampleClient(node)
                  : undefined;
              let snap: number | undefined;
              const containerId = node?.runtime.processIds?.[0];
              if (
                containerId &&
                reading?.syncing &&
                node.spec.specId === 'nethermind'
              ) {
                const sample = current.snap.get(nodeId) ?? createSnapSampler();
                current.snap.set(nodeId, sample);
                snap = sample(containerId, Date.now());
              }
              return {
                snap,
                nodeId,
                serviceId,
                containerStatus,
                reading,
                resource: currentSample(getRuntime().resources[nodeId]),
              };
            }),
          ),
          running && process.env.KINDNODE_PUBLIC_RPC === '1'
            ? reference(network, signal).catch((): undefined => undefined)
            : undefined,
        ]);
        if (signal.aborted) return;
        const value = evaluate(
          id,
          network,
          observations,
          current.progress,
          current.started,
          Date.now(),
          height,
        );
        const previous = getRuntime().packages[id];
        if (
          !running &&
          previous &&
          JSON.stringify(previous.issues) === JSON.stringify(value.issues)
        )
          return;
        publish({ kind: 'health', id, value });
      };
      current.busy = true;
      void sample().finally(() => {
        current.busy = false;
      });
    };
    for (const pkg of packages) {
      if (pkg?.spec?.specId !== 'ethereum') continue;
      const services = pkg.services.map(({ serviceId, node }) => {
        packaged.add(node.id);
        return { serviceId, nodeId: node.id, node: byId.get(node.id) };
      });
      reconcileGroup(pkg.id, getNetwork(pkg.config.configValuesMap), services);
    }
    for (const node of nodes) {
      if (packaged.has(node.id)) continue;
      const translation = node.spec.rpcTranslation;
      if (translation !== 'eth-l1' && translation !== 'eth-l1-beacon') continue;
      reconcileGroup(node.id, getNetwork(node.config.configValuesMap), [
        {
          nodeId: node.id,
          node,
          serviceId:
            translation === 'eth-l1' ? 'executionClient' : 'consensusClient',
        },
      ]);
    }
    for (const [id, group] of groups) {
      if (seen.has(id)) continue;
      group.controller.abort();
      groups.delete(id);
      publish({ kind: 'health', id });
    }
  };
  return {
    reconcile,
    start: (getPackages: () => NodePackage[], getNodes: () => Node[]) => {
      const run = () => reconcile(getPackages(), getNodes(), true);
      run();
      const timer = setInterval(run, cycleMs);
      return () => {
        clearInterval(timer);
        reconcile([], []);
      };
    },
  };
};
