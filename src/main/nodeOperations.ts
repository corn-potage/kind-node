import type { NodeId } from '../common/node';

/**
 * The most recently queued operation for each node or node package ID.
 * Each entry settles when that operation finishes and never rejects.
 */
const queueTails = new Map<NodeId, Promise<void>>();
// A queued package operation can reject at preflight without writing
// status. Only a running operation owns its final status update.
const activeIds = new Set<NodeId>();
export const isNodeOperationActive = (id: NodeId) => activeIds.has(id);
let startupController = new AbortController();
export const startupSignal = () => startupController.signal;

export const setNodeStartsBlocked = (blocked: boolean) => {
  if (blocked) startupController.abort();
  else if (startupController.signal.aborted)
    startupController = new AbortController();
};

export const areNodeStartsBlocked = () => startupSignal().aborted;

export const assertNodeStartsAllowed = () => {
  if (areNodeStartsBlocked()) {
    throw new Error(
      'KindNode is suspending or shutting down. Try again when it is available.',
    );
  }
};

/**
 * Runs `operation` once no earlier operation holds any of `nodeIds`.
 *
 * Start, stop, update and removal of the same node or package wait their turn
 * in the order they were requested instead of failing or overlapping. All IDs
 * are claimed in one synchronous step, so an operation only waits for
 * operations queued before it and two operations cannot wait for each other.
 * Do not call this again for an ID the current operation already holds; use
 * the matching unlocked function instead.
 */
export const withNodeOperations = async <T>(
  nodeIds: NodeId[],
  operation: () => Promise<T>,
): Promise<T> => {
  const ids = [...new Set(nodeIds)];
  const earlier = ids.flatMap((id) => {
    const tail = queueTails.get(id);
    return tail ? [tail] : [];
  });
  let release: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    release = resolve;
  });
  for (const id of ids) queueTails.set(id, finished);
  try {
    await Promise.all(earlier);
    for (const id of ids) activeIds.add(id);
    return await operation();
  } finally {
    release();
    for (const id of ids) {
      activeIds.delete(id);
      if (queueTails.get(id) === finished) queueTails.delete(id);
    }
  }
};

/** True while an operation for this ID is running or waiting its turn. */
export const isNodeOperationPending = (nodeId: NodeId) =>
  queueTails.has(nodeId);
