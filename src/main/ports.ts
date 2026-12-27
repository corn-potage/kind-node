import type Node from '../common/node';
import { NOTIFICATIONS } from './consts/notifications';
import { getPrivateNetworkForNode } from './containers/networkPolicy';
import { allocatePorts, portBindings } from './containers/portBindings';
import { requestJson } from './health/rpc';
import { getNodePackageByServiceNodeId } from './state/nodePackages';
import { getNode, getNodes, updateNode } from './state/nodes';
import { addNotification } from './state/notifications';

const published = (node: Node) =>
  !getPrivateNetworkForNode(
    node,
    getNodePackageByServiceNodeId(node.id),
    getNode,
  );

// Serialize the probe and configuration write across concurrent package starts.
let allocation = Promise.resolve();
export const assignPortsToNode = (node: Node, conflict?: number) => {
  const result = allocation.then(async () => {
    const reserved = getNodes()
      .filter(
        (other) =>
          other &&
          other.id !== node.id &&
          (other.runtime.portsAssigned || other.runtime.initialized),
      )
      .flatMap((other) => portBindings(other, published(other)));
    const assigned = await allocatePorts(
      node,
      published(node),
      reserved,
      undefined,
      conflict,
    );
    assigned.runtime = { ...node.runtime, portsAssigned: true };
    updateNode(assigned);
    return assigned;
  });
  allocation = result.then(
    () => {},
    () => {},
  );
  return result;
};

// Only the explicit menu action uses this external TCP checker. UDP
// reachability cannot be inferred from a failed TCP connection.
export const checkNodePortsAndNotify = async () => {
  try {
    const bindings = getNodes()
      .filter(Boolean)
      .flatMap((node) => portBindings(node, published(node)))
      .filter((b) => b.protocols.includes('tcp'));
    if (!bindings.length) return;
    const ports = bindings.map((b) => b.port).join(',');
    const response = await requestJson(
      `https://port-checker.vercel.app/api/checker?ports=${ports}`,
      AbortSignal.timeout(10000),
    );
    if (
      !response ||
      typeof response !== 'object' ||
      !('open_ports' in response) ||
      !Array.isArray(response.open_ports)
    )
      throw new Error('Invalid port check');
    const open = new Set(response.open_ports.map(Number));
    const closed = bindings.filter((b) => !b.local && !open.has(b.port));
    const exposed = bindings.filter((b) => b.local && open.has(b.port));
    if (closed.length)
      addNotification(
        NOTIFICATIONS.WARNING.P2P_PORTS_CLOSED,
        closed.map((b) => b.port).join(', '),
      );
    if (exposed.length)
      addNotification(
        NOTIFICATIONS.WARNING.UNEXPECTED_PORTS_OPEN,
        exposed.map((b) => b.port).join(', '),
      );
  } catch {
    console.warn('Unable to check public port reachability.');
  }
};
