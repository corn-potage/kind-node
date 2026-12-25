import { randomBytes, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { link, lstat, open, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';

type PublishedSecret = {
  filePath: string;
  device: number;
  inode: number;
};

/** Installs the same secret in each directory without replacing existing files. */
export const createJwtSecretAtDirs = async (
  dirPaths: string[],
): Promise<void> => {
  if (dirPaths.length === 0) return;

  const jwtSecret = randomBytes(32).toString('hex');
  const directories = new Set(
    await Promise.all(dirPaths.map((directory) => realpath(directory))),
  );
  const published: PublishedSecret[] = [];
  const temporaryPaths = new Set<string>();
  try {
    for (const directory of directories) {
      const filePath = path.join(directory, 'jwtsecret');
      const temporaryPath = path.join(directory, `.jwtsecret-${randomUUID()}`);
      const file = await open(temporaryPath, 'wx', 0o600);
      temporaryPaths.add(temporaryPath);
      let identity: Stats;
      try {
        if (process.platform !== 'win32') {
          await file.chmod(0o600);
        }
        identity = await file.stat();
        if (process.platform !== 'win32' && (identity.mode & 0o777) !== 0o600) {
          throw new Error(`Could not protect the JWT secret in ${directory}.`);
        }
        await file.writeFile(jwtSecret);
      } finally {
        await file.close();
      }

      // Publishing via a hard link is atomic and fails if the name is taken.
      await link(temporaryPath, filePath);
      published.push({ filePath, device: identity.dev, inode: identity.ino });
      await unlink(temporaryPath);
      temporaryPaths.delete(temporaryPath);
    }
  } catch (error) {
    const cleanup = await Promise.allSettled([
      ...[...temporaryPaths].map((temporaryPath) => unlink(temporaryPath)),
      ...published.map(async ({ filePath, device, inode }) => {
        const current = await lstat(filePath);
        if (current.dev === device && current.ino === inode) {
          await unlink(filePath);
        }
      }),
    ]);
    const cleanupErrors = cleanup.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        'Could not create the shared JWT secret or clean up all new files.',
      );
    }
    throw error;
  }
};
