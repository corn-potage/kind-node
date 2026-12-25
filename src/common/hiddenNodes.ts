// Node types that are kept in the code but not offered when adding a node.
// Nodes a user already added keep working and stay visible.

// Ethereum Layer 2 nodes (Arbitrum, Optimism, Base) are hidden for v1.
// Set to true to offer them again.
export const SHOW_LAYER_2_NODES = false;

const isLayer2Category = (category?: string): boolean =>
  (category ?? '').split('/').includes('L2');

/**
 * Returns true when a node package should not be offered in the add node flow.
 */
export const isNodePackageHiddenFromAddNode = (spec?: {
  category?: string;
}): boolean => !SHOW_LAYER_2_NODES && isLayer2Category(spec?.category);
