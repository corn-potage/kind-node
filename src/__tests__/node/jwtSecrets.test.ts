import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createJwtSecretAtDirs } from '../../main/util/jwtSecrets';

describe('shared JWT secrets', () => {
  let temporaryDirectory: string;
  let executionDirectory: string;
  let consensusDirectory: string;

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'kindnode-jwt-'));
    executionDirectory = path.join(temporaryDirectory, 'execution');
    consensusDirectory = path.join(temporaryDirectory, 'consensus');
    await Promise.all([
      mkdir(executionDirectory, { mode: 0o700 }),
      mkdir(consensusDirectory, { mode: 0o700 }),
    ]);
  });

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  it('creates identical secrets readable by the owner in private files', async () => {
    await createJwtSecretAtDirs([executionDirectory, consensusDirectory]);

    const executionFile = path.join(executionDirectory, 'jwtsecret');
    const consensusFile = path.join(consensusDirectory, 'jwtsecret');
    const secret = await readFile(executionFile, 'utf8');
    expect(secret).toMatch(/^[\da-f]{64}$/);
    expect(await readFile(consensusFile, 'utf8')).toBe(secret);
    expect(await readdir(executionDirectory)).toEqual(['jwtsecret']);
    expect(await readdir(consensusDirectory)).toEqual(['jwtsecret']);

    if (process.platform !== 'win32') {
      for (const filePath of [executionFile, consensusFile]) {
        const ownership = await stat(filePath);
        expect(ownership.mode & 0o777).toBe(0o600);
        expect(ownership.uid).toBe(process.getuid?.());
      }
    }
  });

  it('preserves an existing secret and rolls back the first new file', async () => {
    const existingFile = path.join(consensusDirectory, 'jwtsecret');
    await writeFile(existingFile, 'existing-secret');
    if (process.platform !== 'win32') await chmod(existingFile, 0o640);
    const permissions = (await stat(existingFile)).mode;

    await expect(
      createJwtSecretAtDirs([executionDirectory, consensusDirectory]),
    ).rejects.toMatchObject({ code: 'EEXIST' });

    expect(await readdir(executionDirectory)).toEqual([]);
    expect(await readdir(consensusDirectory)).toEqual(['jwtsecret']);
    expect(await readFile(existingFile, 'utf8')).toBe('existing-secret');
    expect((await stat(existingFile)).mode).toBe(permissions);
  });

  it.skipIf(process.platform === 'win32')(
    'refuses to write through an existing symlink',
    async () => {
      const target = path.join(temporaryDirectory, 'unrelated');
      await writeFile(target, 'unrelated data');
      await symlink(target, path.join(consensusDirectory, 'jwtsecret'));

      await expect(
        createJwtSecretAtDirs([executionDirectory, consensusDirectory]),
      ).rejects.toMatchObject({ code: 'EEXIST' });

      expect(await readFile(target, 'utf8')).toBe('unrelated data');
      expect(await readdir(executionDirectory)).toEqual([]);
    },
  );
});
