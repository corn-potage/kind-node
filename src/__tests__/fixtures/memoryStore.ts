/**
 * An in-memory stand-in for src/main/state/store.ts. Like electron-store, it
 * hands out copies. Use it as a mock factory:
 * vi.mock('../../main/state/store', () => memoryStoreModule());
 */
export const memoryStoreModule = () => {
  const values = new Map<string, unknown>();
  return {
    default: {
      get: (key: string) => structuredClone(values.get(key)),
      set: (key: string, value: unknown) =>
        values.set(key, structuredClone(value)),
      onDidChange: () => () => {},
    },
    assertStoreMigrated: () => {},
    getStoreMigrationResult: () => ({ status: 'current', version: 2 }),
  };
};
