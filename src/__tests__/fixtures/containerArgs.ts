import type Node from '../../common/node';
import {
  buildInitSpec,
  buildRunSpec,
} from '../../main/containers/containerSpec';
import {
  type PrivateNetwork,
  getPrivateNetworkForNode,
} from '../../main/containers/networkPolicy';
import { toPodmanRunArgs } from '../../main/podman/podmanArgs';
import { podmanRuntime } from '../../main/podman/podmanRuntime';
import { getNodePackageByServiceNodeId } from '../../main/state/nodePackages';
import { getNode } from '../../main/state/nodes';

/** The network a node joins, read from the (usually mocked) stores. */
const storedNetwork = (node: Node) =>
  getPrivateNetworkForNode(
    node,
    getNodePackageByServiceNodeId(node.id),
    getNode,
  );

/** Arguments after `podman` that start the node's client container. */
export const createRunArgs = (
  node: Node,
  network: PrivateNetwork | undefined = storedNetwork(node),
  checkpointDirectory?: string,
) => toPodmanRunArgs(buildRunSpec(node, network, checkpointDirectory));

/** Arguments after `podman` for the node's init container. */
export const createInitArgs = (node: Node) =>
  toPodmanRunArgs(buildInitSpec(node, storedNetwork(node)));

export const createRunCommandForDisplay = (node: Node) =>
  podmanRuntime.formatRunCommand(buildRunSpec(node, storedNetwork(node)));
