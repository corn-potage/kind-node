import type { Benchmark } from '../../common/system';
import store from './store';

export const BENCHMARKS_KEY = 'benchmarks';

/**
 * Called on app launch.
 * Initializes internal data structures for readiness.
 */
const initialize = () => {
  const benchmarks = store.get(BENCHMARKS_KEY);
  if (!benchmarks) {
    store.set(BENCHMARKS_KEY, []);
  }
};
initialize();

export const getBenchmarks = (): Benchmark[] =>
  (store.get(BENCHMARKS_KEY) as Benchmark[] | undefined) ?? [];

export const addBenchmark = (benchmark: Benchmark) => {
  const benchmarks = getBenchmarks();
  benchmarks.unshift(benchmark);
  store.set(BENCHMARKS_KEY, benchmarks);
  return benchmarks;
};
