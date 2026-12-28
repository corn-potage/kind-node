import { useEffect, useState } from 'react';
import electron from '../../../renderer/electronGlobal.js';
import type { NodeOverviewProps } from '../../Generics/redesign/consts.js';
import Update from './Update';

export interface UpdateWrapperProps {
  modalOnClose: () => void;
  deeplink: string;
  nodeOverview: NodeOverviewProps;
}

const UpdateWrapper = ({
  modalOnClose,
  deeplink,
  nodeOverview,
}: UpdateWrapperProps) => {
  const [updateStatus, setUpdateStatus] = useState<string>('checking');
  const [isUpdating, setIsUpdating] = useState<boolean>(false);

  const isUpdateAvailable = async () => {
    const isAvailable = await electron.getCheckForControllerUpdate(
      nodeOverview.nodeId,
    );
    setTimeout(() => {
      setUpdateStatus(isAvailable ? 'updateAvailable' : 'latestVersion');
    }, 1000);
  };

  useEffect(() => {
    console.log('deeplink', deeplink);
    if (deeplink === 'update') {
      setUpdateStatus('updateAvailable');
    } else if (deeplink === 'check') {
      isUpdateAvailable();
    }
  }, [deeplink]);

  const handleUpdate = async () => {
    if (isUpdating) return;
    setIsUpdating(true);
    setUpdateStatus('installing');
    try {
      const result = await electron.applyNodeUpdate(nodeOverview.nodeId);
      setUpdateStatus(
        result === 'configured'
          ? 'configured'
          : result
            ? 'successfullyUpdated'
            : 'failed',
      );
    } catch (error) {
      setUpdateStatus('failed');
      console.error('Unable to apply the client update.', error);
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <Update
      updateStatus={updateStatus}
      isUpdating={isUpdating}
      onUpdate={handleUpdate}
      modalOnClose={modalOnClose}
      nodeOverview={nodeOverview}
    />
  );
};

export default UpdateWrapper;
