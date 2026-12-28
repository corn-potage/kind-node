import type { FileDownloadProgress } from '../../common/system';
import { CHANNELS, send } from '../messenger';

export const sendMessageOnDownloadProgress = (
  downloadProgress: FileDownloadProgress,
) => {
  send(CHANNELS.podman, downloadProgress);
};

export const sendMessageOnGrantPermissionToInstallPodman = (
  isGrantedPermission: boolean,
) => {
  send(CHANNELS.podmanInstall, {
    messageId: 'isGrantedPermission',
    value: isGrantedPermission,
  });
};
