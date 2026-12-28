import { configureStore } from '@reduxjs/toolkit';
import { expect, test, vi } from 'vitest';
import {
  type RuntimeChange,
  type RuntimeState,
  emptyRuntime,
} from '../../common/health';
import { initialize } from '../../renderer/ipc';
import runtime from '../../renderer/state/runtime';

const bridge = vi.hoisted(() => ({
  getRuntime: vi.fn<() => Promise<RuntimeState>>(),
  onRuntimeChange:
    vi.fn<(listener: (change: RuntimeChange) => void) => () => void>(),
  getUserNodes: async () => ({ nodes: {} }),
  getUserNodePackages: async () => ({ nodes: {} }),
  ipcRenderer: { on: () => () => {} },
}));
vi.mock('../../renderer/electronGlobal', () => ({ default: bridge }));

test('buffers deltas during startup and replaces the subscription and snapshot on reopen', async () => {
  const store = configureStore({ reducer: runtime });
  const unsubscribe = vi.fn();
  bridge.onRuntimeChange.mockReturnValue(unsubscribe);
  const snapshot = Promise.withResolvers<RuntimeState>();
  bridge.getRuntime.mockReturnValueOnce(snapshot.promise);
  const ready = initialize(store.dispatch);
  const listener = bridge.onRuntimeChange.mock.calls[0][0];
  listener({ kind: 'resources', id: 'el', value: { at: 1 } });
  listener({ kind: 'resources', id: 'el', value: { at: 2 } });
  snapshot.resolve({ ...emptyRuntime(), resources: { el: [{ at: 1 }] } });
  await ready;
  expect(store.getState().resources.el).toEqual([{ at: 2 }, { at: 1 }]);
  bridge.getRuntime.mockResolvedValueOnce({
    ...emptyRuntime(),
    resources: { cl: [{ at: 5 }] },
  });
  await initialize(store.dispatch);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(store.getState().resources).toEqual({ cl: [{ at: 5 }] });
  // A changed client keeps its samples as history only.
  bridge.onRuntimeChange.mock.calls[1][0]({ kind: 'resources', id: 'cl' });
  expect(store.getState().resources.cl).toEqual([{ at: 5, historical: true }]);
  bridge.onRuntimeChange.mock.calls[1][0]({
    kind: 'resourceHistory',
    id: 'cl',
  });
  expect(store.getState()).toEqual(emptyRuntime());
});
