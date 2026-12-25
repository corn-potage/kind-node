import type Node from '../../common/node';
import type { DockerExecution } from '../../common/nodeSpec';

export const getManagedStorageUserNamespace = (
  node: Node,
  localRootlessLinux = process.platform === 'linux' &&
    Boolean(process.getuid?.()) &&
    !process.env.CONTAINER_HOST &&
    !process.env.CONTAINER_CONNECTION,
): string => {
  if (!localRootlessLinux || !node.runtime.storageOwnership) return '';

  const { imageName } = node.spec.execution as DockerExecution;
  if (
    node.spec.specId === 'pathfinder' &&
    imageName === 'docker.io/eqlabs/pathfinder'
  ) {
    // Pathfinder uses 1000:1000. Map the host owner to that image user.
    return ' --userns=keep-id:uid=1000,gid=1000';
  }
  if (
    node.spec.specId === 'itzg-minecraft' &&
    imageName === 'docker.io/itzg/minecraft-server'
  ) {
    // The bundled spec requests the host UID:GID as the container user.
    return ' --userns=keep-id';
  }
  return '';
};

// runCommand uses a shell. Preserve literal paths inside its double quotes.
export const escapeVolumePath = (directory: string) => {
  if (process.platform === 'win32') {
    if (/[%!"\r\n]/u.test(directory)) {
      throw new Error(
        'Choose a storage path without shell expansion characters.',
      );
    }
    return directory;
  }
  return directory.replace(/["$`\\]/gu, '\\$&');
};
