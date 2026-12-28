import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as base, vi } from 'vitest';
import type { runCommand } from '../../../main/podman/podman';

type StorageFixture = {
  userData: string;
  selectedStorage: string;
  writeConfig: (state: Record<string, unknown>) => Promise<void>;
};

export const test = base.extend<{ storage: StorageFixture }>({
  // biome-ignore lint/correctness/noEmptyPattern: Vitest requires a destructured fixture context.
  storage: async ({}, use) => {
    const root = await mkdtemp(join(tmpdir(), 'kind-node-test-'));
    try {
      const userData = join(root, 'user data');
      const selectedStorage = join(root, 'selected storage');
      await Promise.all([mkdir(userData), mkdir(selectedStorage)]);
      await use({
        userData,
        selectedStorage,
        writeConfig: (state) =>
          writeFile(join(userData, 'config.json'), JSON.stringify(state)),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
});

export const mockContainerCommands = (
  commands: Record<string, string | Error>,
) =>
  vi.fn<typeof runCommand>(async (args) => {
    // Keyed by the arguments joined with spaces, e.g. 'ps --no-trunc'.
    const command = args.join(' ');
    if (!Object.hasOwn(commands, command)) {
      throw new Error(`Unexpected container command: ${command}`);
    }
    const output = commands[command];
    if (output instanceof Error) throw output;
    return output;
  });
