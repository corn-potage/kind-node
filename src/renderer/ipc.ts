import type { RuntimeChange } from '../common/health';
import type { UserNodePackages, UserNodes } from '../common/node';
import { CHANNELS } from '../main/messenger';
import electron from './electronGlobal';
import { updateUserNodePackages, updateUserNodes } from './state/node';
import { initializeRuntime, updateRuntime } from './state/runtime';
import { recordSync } from './state/syncHistory';

/**
 * Subscribes to a main-to-renderer channel and returns the function that
 * removes this subscription, for use as a React effect cleanup.
 */
export const subscribeToChannel = (
  channel: string,
  listener: (...args: any[]) => void,
): (() => void) => {
  const unsubscribe: unknown = electron.ipcRenderer.on(channel, listener);
  if (typeof unsubscribe === 'function') return unsubscribe as () => void;
  // Test doubles of ipcRenderer don't return an unsubscribe function.
  return () => electron.ipcRenderer.removeListener(channel, listener);
};

let unsubscribeFromNodes: (() => void)[] = [];

export const initialize = async (dispatch: any) => {
  // Safe to call again: replaces the previous subscriptions.
  for (const unsubscribe of unsubscribeFromNodes) unsubscribe();
  unsubscribeFromNodes = [];
  const subscriptions = unsubscribeFromNodes;
  // Subscribe before the initial read. Buffer racing deltas and avoid
  // applying a sample twice when it was already included in the snapshot.
  let queued: RuntimeChange[] = [];
  subscriptions.push(
    electron.onRuntimeChange((change) => {
      if (change.kind === 'health') recordSync(change.value);
      if (queued) queued.push(change);
      else dispatch(updateRuntime(change));
    }),
  );
  const [snapshot, initUserNodes] = await Promise.all([
    electron.getRuntime(),
    electron.getUserNodes(),
  ]);
  if (subscriptions !== unsubscribeFromNodes) return;
  Object.values(snapshot.packages).forEach(recordSync);
  dispatch(initializeRuntime(snapshot));
  for (const change of queued) dispatch(updateRuntime(change));
  queued = undefined;
  console.log('Fetching initial userNodes');
  dispatch(updateUserNodes(initUserNodes));
  console.log('Listening to IPC channel userNodes');
  unsubscribeFromNodes.push(
    subscribeToChannel(CHANNELS.userNodes, (message: UserNodes[]) => {
      const userNodes: UserNodes = message[0];
      dispatch(updateUserNodes(userNodes));
    }),
  );

  const initUserNodePackages = await electron.getUserNodePackages();
  if (subscriptions !== unsubscribeFromNodes) return;
  console.log('Fetching initial userNodePackages');
  dispatch(updateUserNodePackages(initUserNodePackages));
  console.log('Listening to IPC channel userNodePackages');
  unsubscribeFromNodes.push(
    subscribeToChannel(
      CHANNELS.userNodePackages,
      (message: UserNodePackages[]) => {
        const userNodePackages: UserNodePackages = message[0];
        dispatch(updateUserNodePackages(userNodePackages));
      },
    ),
  );
};
