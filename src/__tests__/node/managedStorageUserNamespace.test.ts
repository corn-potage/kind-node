import { describe, expect, it } from 'vitest';
import type Node from '../../common/node';
import {
  assertVolumePath,
  getManagedStorageUserNamespace,
} from '../../main/podman/managedStorageUserNamespace';

describe('private storage bind mounts', () => {
  it.each([
    [
      'pathfinder',
      'docker.io/eqlabs/pathfinder',
      ['--userns=keep-id:uid=1000,gid=1000'],
    ],
    ['itzg-minecraft', 'docker.io/itzg/minecraft-server', ['--userns=keep-id']],
    ['geth', 'docker.io/ethereum/client-go', []],
    ['pathfinder', 'custom-image', []],
  ])('selects the owner mapping for %s (%s)', (specId, imageName, expected) => {
    const node = {
      spec: { specId, execution: { imageName } },
      runtime: {
        storageOwnership: {
          parentPath: '/storage',
          parentInode: '1',
          directoryInode: '2',
        },
      },
    } as Node;
    expect(getManagedStorageUserNamespace(node, true)).toEqual(expected);
    expect(getManagedStorageUserNamespace(node, false)).toEqual([]);
    node.runtime.storageOwnership = undefined;
    expect(getManagedStorageUserNamespace(node, true)).toEqual([]);
  });

  it('keeps spaces and shell characters in a storage path literal', () => {
    expect(assertVolumePath('/a b/$HOME/"`x`')).toBe('/a b/$HOME/"`x`');
  });

  it.skipIf(process.platform === 'win32')(
    'rejects a storage path Podman would split on a colon',
    () => {
      expect(() => assertVolumePath('/a:b')).toThrow('colon');
      expect(() => assertVolumePath('/a\nb')).toThrow('line breaks');
    },
  );
});
