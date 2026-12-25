import {
  type BulkRemovalPlan,
  removeAllNodePackages,
} from './nodePackageManager';
import uninstallPodman from './podman/uninstall/uninstall';

/**
 * Uninstalls and deletes dependencies, removes all nodes and delets their data.
 * The only thing it keeps are KindNode app settings.
 * Technicals:
 * podman machine rm kindnode-machine
 * remove files at podman path
 * remove all nodes
 * delete nodes directory
 * todo: (linux) remove source from package thingy?
 * todo: (windows) unregister fedora wsl2 distro?
 */
const nuclearUninstall = async (plan: BulkRemovalPlan) => {
  // remove all node packages (removes each package's nodes/clients/services too)
  await removeAllNodePackages(plan);
  // todo: delete nodes dir or other NN data (preferences?)
  const result = await uninstallPodman();
  if (typeof result === 'object') throw new Error(result.error);
  if (!result)
    throw new Error('Could not uninstall Podman. Check Podman and try again.');
};

export default nuclearUninstall;
