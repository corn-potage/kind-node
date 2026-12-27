import type Node from './node';
import type { NodeId, NodePackage, NodeService } from './node';

/**
 * Shared lookups between node packages and their clients. A package stores
 * only references to its clients, so both processes resolve current client
 * state the same way, from the user's node records.
 */

export type NodeLookup = (id: NodeId) => Node | undefined;

/** Builds a lookup from a node map such as `userNodes.nodes`. */
export const lookupIn =
  (nodes: Record<NodeId, Node | undefined> | undefined): NodeLookup =>
  (id) =>
    nodes?.[id];

export const getServiceNodeIds = (nodePackage: Pick<NodePackage, 'services'>) =>
  nodePackage.services.map(({ node }) => node.id);

export const findService = (
  nodePackage: Pick<NodePackage, 'services'>,
  serviceId: string,
): NodeService | undefined =>
  nodePackage.services.find((service) => service.serviceId === serviceId);

/** The package that has the node as one of its clients. */
export const findPackageForNode = <T extends Pick<NodePackage, 'services'>>(
  packages: (T | undefined)[],
  nodeId: NodeId,
): T | undefined =>
  packages.find((nodePackage) =>
    nodePackage?.services.some(({ node }) => node.id === nodeId),
  );

export type ResolvedService = NodeService & { record: Node | undefined };

/** Each service with its current client record, which may be missing. */
export const resolveServices = (
  nodePackage: Pick<NodePackage, 'services'>,
  lookup: NodeLookup,
): ResolvedService[] =>
  nodePackage.services.map((service) => ({
    ...service,
    record: lookup(service.node.id),
  }));

/** The current record of the client that provides a service. */
export const getServiceNode = (
  nodePackage: Pick<NodePackage, 'services'>,
  serviceId: string,
  lookup: NodeLookup,
) => {
  const service = findService(nodePackage, serviceId);
  return service ? lookup(service.node.id) : undefined;
};

/** Current client records of a package, leaving out missing ones. */
export const getServiceNodes = (
  nodePackage: Pick<NodePackage, 'services'>,
  lookup: NodeLookup,
): Node[] =>
  nodePackage.services.flatMap(({ node }) => {
    const record = lookup(node.id);
    return record ? [record] : [];
  });
