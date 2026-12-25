// Node packages that are kept in the code but not offered when adding a node.
// Nodes a user already added keep working and stay visible.
// Remove an id from this list to offer that node again.
export const HIDDEN_NODE_PACKAGE_IDS: readonly string[] = [
  // Ethereum Layer 2
  'arbitrum',
  'optimism',
  'base',
  // Other networks and apps
  'farcaster',
  'home-assistant',
  'minecraft',
];

/**
 * Returns true when a node package should not be offered in the add node flow.
 */
export const isNodePackageHiddenFromAddNode = (spec?: {
  specId?: string;
}): boolean =>
  spec?.specId !== undefined && HIDDEN_NODE_PACKAGE_IDS.includes(spec.specId);
