import type { FailSystemRequirementsData } from '../common/system';
import { isMac, isWindows } from './platform';
import { getFailSystemRequirements as linuxGetFailSystemRequirements } from './podman/linux-check';
import { getFailSystemRequirements as macOsGetFailSystemRequirements } from './podman/podman-desktop/macos-check';
import { getFailSystemRequirements as winGetFailSystemRequirements } from './podman/podman-desktop/windows-check';

/**
 *  These are the bare minimum system requirements for using KindNode, primarily
 *  running any type of container. The user may be able to navigate the app with requirements
 *  less than these.
 *  Right now it is just based on Podman requirements
 * @returns FailSystemRequirementsData
 */
export const getFailSystemRequirements =
  async (): Promise<FailSystemRequirementsData> => {
    if (isMac()) {
      return {
        operatingSystem: 'macOS',
        failedRequirements: macOsGetFailSystemRequirements(),
      };
    }
    if (isWindows()) {
      return {
        operatingSystem: 'Windows',
        failedRequirements: await winGetFailSystemRequirements(),
      };
    }
    // no minimum system requirements for linux at the moment
    return {
      operatingSystem: 'Linux',
      failedRequirements: await linuxGetFailSystemRequirements(),
    };
  };
