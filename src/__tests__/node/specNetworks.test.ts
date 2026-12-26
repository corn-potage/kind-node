import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';

const SPECS_DIR = path.join(__dirname, '../../common/NodeSpecs');
// Networks that were shut down and can no longer be synced.
const RETIRED = /holesky|goerli|ropsten|rinkeby|kiln|prater/i;

it('no bundled node spec offers a retired network', async () => {
  const offenders: string[] = [];
  for (const dir of await readdir(SPECS_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    for (const file of await readdir(path.join(SPECS_DIR, dir.name))) {
      if (!file.endsWith('.json')) continue;
      const text = await readFile(path.join(SPECS_DIR, dir.name, file), 'utf8');
      if (RETIRED.test(text)) offenders.push(`${dir.name}/${file}`);
    }
  }
  expect(offenders).toEqual([]);
});
