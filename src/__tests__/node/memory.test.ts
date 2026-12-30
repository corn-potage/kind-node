import { expect, it } from 'vitest';
import { applyMemory } from '../../main/containers/memory';

it('respects existing options and unknown capacity', () => {
  const spec = { env: ['JAVA_OPTS=-Xmx9g'], command: ['--cache=512'] };
  applyMemory(spec, 'teku-beacon', '8', 0);
  applyMemory(spec, 'geth', '4', 0);
  applyMemory(spec, 'erigon', 'Automatic', 0);
  applyMemory(spec, 'nethermind', undefined, 32 * 2 ** 30);
  expect(spec.env).toEqual(['JAVA_OPTS=-Xmx9g']);
  expect(spec.command).toEqual(['--cache=512']);
});

it('translates targets to client units', () => {
  const spec = { env: [], command: [] };
  applyMemory(spec, 'teku-beacon', 'Automatic', 32 * 2 ** 30);
  applyMemory(spec, 'geth', '4', 0);
  applyMemory(spec, 'nethermind', '2', 0);
  expect(spec.env).toEqual(['JAVA_OPTS=-Xmx8g']);
  expect(spec.command).toEqual(['--cache=4096', '--Init.MemoryHint=2147483648']);
});
