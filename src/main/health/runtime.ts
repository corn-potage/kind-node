import {
  type RuntimeChange,
  applyRuntimeChange,
  emptyRuntime,
} from '../../common/health';

const runtime = emptyRuntime();
const listeners = new Set<(change: RuntimeChange) => void>();
export const getRuntime = () => runtime;
export const subscribeRuntime = (listener: (change: RuntimeChange) => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const publish = (change: RuntimeChange) => {
  applyRuntimeChange(runtime, change);
  for (const listener of listeners) listener(change);
};
