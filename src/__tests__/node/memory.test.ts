import { expect, it } from 'vitest';
import { applyMemory } from '../../main/containers/memory';

function options(id: string, gib: number, policy?: string, env: string[] = []) {
  applyMemory({ env }, id, policy, gib * 2 ** 30);
  return env;
}

it('uses Besu heap tiers and leaves smaller Teku hosts alone', () => {
  expect(options('besu', 8, 'Automatic')).toEqual(['BESU_OPTS=-Xmx3g']);
  expect(options('besu', 15.5, 'Automatic')).toEqual(['BESU_OPTS=-Xmx5g']);
  expect(options('besu', 24, 'Automatic')).toEqual(['BESU_OPTS=-Xmx8g']);
  expect(options('teku-beacon', 16, 'Automatic')).toEqual([]);
  expect(options('teku-beacon', 32, 'Automatic')).toEqual(['JAVA_OPTS=-Xmx8g']);
});

it('supports manual heaps without replacing explicit JVM settings', () => {
  expect(options('teku-beacon', 0, '6')).toEqual(['JAVA_OPTS=-Xmx6g']);
  expect(options('besu', 0, '4')).toEqual(['BESU_OPTS=-Xmx4g']);
  const custom = 'JAVA_TOOL_OPTIONS=-Xmx9g';
  expect(options('besu', 32, '8', [custom])).toEqual([custom]);
});

it('ignores old policies on other clients and preserves defaults', () => {
  expect(options('geth', 32, '4')).toEqual([]);
  expect(options('besu', 0, 'Automatic')).toEqual([]);
  expect(options('besu', 32)).toEqual([]);
  expect(options('besu', 32, 'Client default')).toEqual([]);
  expect(options('besu', 32, '8 -other')).toEqual([]);
});
