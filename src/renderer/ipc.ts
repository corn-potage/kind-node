import type { RuntimeChange } from '../common/health';
import {
  CHANNELS,
  type RendererChannel,
  type RendererListener,
} from '../common/ipc';
import type { UserNodePackages, UserNodes } from '../common/node';
import electron from './electronGlobal';
import { updateUserNodePackages, updateUserNodes } from './state/node';
import { initializeRuntime, updateRuntime } from './state/runtime';
import { migrateLegacySyncHistory } from './state/syncHistory';

/**
 * Subscribes to a main-to-renderer channel and returns the function that
 * removes this subscription, for use as a React effect cleanup.
 */
export const subscribeToChannel = <C extends RendererChannel>(
  channel: C,
  listener: RendererListener<C>,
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
      if (queued) queued.push(change);
      else dispatch(updateRuntime(change));
    }),
  );
  const [snapshot, initUserNodes] = await Promise.all([
    electron.getRuntime(),
    electron.getUserNodes(),
  ]);
  if (subscriptions !== unsubscribeFromNodes) return;
  dispatch(initializeRuntime(snapshot));
  for (const change of queued) dispatch(updateRuntime(change));
  queued = undefined;
  console.log('Fetching initial userNodes');
  dispatch(updateUserNodes(initUserNodes));
  console.log('Listening to IPC channel userNodes');
  unsubscribeFromNodes.push(
    subscribeToChannel(CHANNELS.userNodes, (userNodes) => {
      dispatch(updateUserNodes(userNodes));
    }),
  );

  void migrateLegacySyncHistory();
  const initUserNodePackages = await electron.getUserNodePackages();
  if (subscriptions !== unsubscribeFromNodes) return;
  console.log('Fetching initial userNodePackages');
  dispatch(updateUserNodePackages(initUserNodePackages));
  console.log('Listening to IPC channel userNodePackages');
  unsubscribeFromNodes.push(
    subscribeToChannel(CHANNELS.userNodePackages, (userNodePackages) => {
      dispatch(updateUserNodePackages(userNodePackages));
    }),
  );
};
