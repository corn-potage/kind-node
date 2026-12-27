import type { NodeId, NodePackage, UserNodePackages } from '../../common/node';
import { findPackageForNode } from '../../common/nodeSelectors';
import { CHANNELS, send } from '../messenger';
import store from './store';

export const USER_NODE_PACKAGES_KEY = 'userNodePackages';
const NODES_KEY = 'nodes';
const NODE_IDS_KEY = 'nodeIds';
/**
 * This format allows for both hash lookup (nodes) and
 * convenient retrevial of all IDs with ordering (nodeIds).
 * nodes = {
 *  nodeId: {
 *    ...node
 *  },
 * }
 * nodeIds = [id2, id3, id1] // stored in display order
 *
 * A package lists its clients by reference only. Their records, and so
 * their current state, live in the user's nodes (see state/nodes.ts).
 */

/**
 * Called on app launch.
 * Initializes internal data structures for readiness.
 */
const initialize = () => {
  let userNodePackages = store.get(USER_NODE_PACKAGES_KEY) as
    | Partial<UserNodePackages>
    | undefined;
  if (!userNodePackages || typeof userNodePackages !== 'object') {
    userNodePackages = {};
    store.set(USER_NODE_PACKAGES_KEY, {});
  }
  if (!userNodePackages.nodes || typeof userNodePackages.nodes !== 'object') {
    store.set(`${USER_NODE_PACKAGES_KEY}.${NODES_KEY}`, {});
  }
  if (!Array.isArray(userNodePackages.nodeIds)) {
    store.set(`${USER_NODE_PACKAGES_KEY}.${NODE_IDS_KEY}`, []);
  }

  // Notify the UI when values change
  store.onDidChange(USER_NODE_PACKAGES_KEY, (newValue) => {
    send(CHANNELS.userNodePackages, newValue as UserNodePackages);
  });
};
initialize();

export const clear = () => {
  store.set(USER_NODE_PACKAGES_KEY, { [NODES_KEY]: {}, [NODE_IDS_KEY]: [] });
};

export const getUserNodePackages = (): UserNodePackages =>
  store.get(USER_NODE_PACKAGES_KEY) as UserNodePackages;

export const getNodePackages = (): NodePackage[] => {
  const userNodePackages = getUserNodePackages();
  return userNodePackages.nodeIds.map(
    (nodeId) => userNodePackages.nodes[nodeId],
  );
};

export const getNodePackage = (nodeId: NodeId): NodePackage | undefined =>
  store.get(`${USER_NODE_PACKAGES_KEY}.${NODES_KEY}.${nodeId}`) as
    | NodePackage
    | undefined;

/** The package that has this node as one of its clients, if any. */
export const getNodePackageByServiceNodeId = (nodeId: NodeId) =>
  findPackageForNode(getNodePackages(), nodeId);

export const addNodePackage = (newNode: NodePackage) => {
  const userNodePackages = getUserNodePackages();
  const { nodes, nodeIds } = userNodePackages;
  if (nodes[newNode.id]) {
    // 2 nodes have matching uuids, you won the lottery
    throw new Error('Unable to add the node. Please try again.');
  }
  nodes[newNode.id] = newNode;
  nodeIds.push(newNode.id);
  store.set(USER_NODE_PACKAGES_KEY, { nodes, nodeIds });
  return newNode;
};

// todo: put a lock on anything that changes nodes array
//  or process events in a queue?
export const updateNodePackage = (node: NodePackage) => {
  store.set(`${USER_NODE_PACKAGES_KEY}.${NODES_KEY}.${node.id}`, { ...node });
  return getNodePackage(node.id) as NodePackage;
};

// todo: remove node services
export const removeNodePackage = (nodeId: NodeId) => {
  // todo: check if node can be removed. Is it stopped?
  // todo: stop & remove container
  const userNodePackages = getUserNodePackages();
  const { nodes, nodeIds } = userNodePackages;
  const nodeToRemove = nodes[nodeId];
  if (!nodeToRemove) {
    throw new Error(`Unable to remove node. ${nodeId} not found.`);
  }
  delete nodes[nodeId];
  const newNodeIds = nodeIds.filter((id) => id !== nodeId); // will return ['A', 'C']
  store.set(USER_NODE_PACKAGES_KEY, { nodes, nodeIds: newNodeIds });
  return nodeToRemove;
};

export const openNodePackageScreen = async (nodeId: NodeId) => {
  send(CHANNELS.openNodePackageScreen, nodeId);
};
