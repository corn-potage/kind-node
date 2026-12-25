import { describe, expect, it } from 'vitest';
import arbitrumv1 from '../../common/NodeSpecs/arbitrum/arbitrum-v1.0.0.json';
import basev1 from '../../common/NodeSpecs/base/base-v1.0.0.json';
import ethereumv1 from '../../common/NodeSpecs/ethereum/ethereum-v1.0.0.json';
import farcasterv1 from '../../common/NodeSpecs/farcaster/farcaster-v1.0.0.json';
import homeAssistantv1 from '../../common/NodeSpecs/home-assistant/home-assistant-v1.0.0.json';
import minecraftv1 from '../../common/NodeSpecs/minecraft/minecraft-v1.0.0.json';
import optimismv1 from '../../common/NodeSpecs/optimism/optimism-v1.0.0.json';
import { isNodePackageHiddenFromAddNode } from '../../common/hiddenNodes';

describe('Hidden node packages in the add node flow', () => {
  it('hides every bundled package except Ethereum', () => {
    for (const spec of [
      arbitrumv1,
      optimismv1,
      basev1,
      farcasterv1,
      homeAssistantv1,
      minecraftv1,
    ]) {
      expect(isNodePackageHiddenFromAddNode(spec)).toBe(true);
    }
  });

  it('keeps Ethereum', () => {
    expect(isNodePackageHiddenFromAddNode(ethereumv1)).toBe(false);
    expect(isNodePackageHiddenFromAddNode(undefined)).toBe(false);
    expect(isNodePackageHiddenFromAddNode({})).toBe(false);
  });
});
