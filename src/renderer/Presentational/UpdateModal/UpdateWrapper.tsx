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

  useEffect(() => {
    let active = true;
    if (deeplink === 'update') setUpdateStatus('updateAvailable');
    else if (deeplink === 'check') {
      setUpdateStatus('checking');
      void electron
        .getCheckForControllerUpdate(nodeOverview.nodeId)
        .then((available) => {
          if (active)
            setUpdateStatus(available ? 'updateAvailable' : 'latestVersion');
        })
        .catch(() => {
          if (active) setUpdateStatus('checkFailed');
        });
    }
    return () => {
      active = false;
    };
  }, [deeplink, nodeOverview.nodeId]);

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
