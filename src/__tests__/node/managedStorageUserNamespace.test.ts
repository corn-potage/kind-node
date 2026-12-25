import { describe, expect, it } from 'vitest';
import type Node from '../../common/node';
import {
  escapeVolumePath,
  getManagedStorageUserNamespace,
} from '../../main/podman/managedStorageUserNamespace';

describe('private storage bind mounts', () => {
  it.each([
    [
      'pathfinder',
      'docker.io/eqlabs/pathfinder',
      ' --userns=keep-id:uid=1000,gid=1000',
    ],
    ['itzg-minecraft', 'docker.io/itzg/minecraft-server', ' --userns=keep-id'],
    ['geth', 'docker.io/ethereum/client-go', ''],
    ['pathfinder', 'custom-image', ''],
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
    expect(getManagedStorageUserNamespace(node, true)).toBe(expected);
    expect(getManagedStorageUserNamespace(node, false)).toBe('');
    node.runtime.storageOwnership = undefined;
    expect(getManagedStorageUserNamespace(node, true)).toBe('');
  });

  it.skipIf(process.platform === 'win32')(
    'escapes literal shell characters inside a quoted mount',
    () => {
      expect(escapeVolumePath('/a b/$HOME/"')).toBe('/a b/\\$HOME/\\"');
    },
  );
});
