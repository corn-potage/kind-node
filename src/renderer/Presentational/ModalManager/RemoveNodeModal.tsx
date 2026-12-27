import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RemovalOptions } from '../../../common/node';
import { Modal } from '../../Generics/redesign/Modal/Modal';
import electron from '../../electronGlobal';
import { useAppSelector } from '../../state/hooks';
import { selectSelectedNodePackage, selectUserNodes } from '../../state/node';
import RemoveNode from '../RemoveNodeModal/RemoveNode';

type Props = {
  modalOnClose: () => void;
};

export const RemoveNodeModal = ({ modalOnClose }: Props) => {
  const selectedNodePackage = useAppSelector(selectSelectedNodePackage);
  const resources = useAppSelector((state) => state.runtime.resources);
  const userNodes = useAppSelector(selectUserNodes);
  const [keepData, setKeepData] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string>();
  const { t } = useTranslation();

  // The package's embedded service records may be older than the node store.
  const records = selectedNodePackage
    ? [
        selectedNodePackage,
        ...selectedNodePackage.services.map(
          ({ node }) => userNodes?.nodes[node.id],
        ),
      ]
    : [];
  const managedPaths = records.flatMap((record) => {
    const runtime = record?.runtime;
    return runtime?.storageOwnership && runtime.dataDir
      ? [runtime.dataDir]
      : [];
  });
  const storagePaths =
    managedPaths.length > 0 && managedPaths.length === records.length
      ? [...new Set(managedPaths)]
      : undefined;

  const close = () => {
    if (!isRemoving) modalOnClose();
  };

  const removeNode = async () => {
    if (!selectedNodePackage || isRemoving) return;

    setErrorMessage(undefined);
    setIsRemoving(true);

    try {
      const options: RemovalOptions =
        storagePaths && !keepData
          ? { isDeleteStorage: true, expectedStoragePaths: storagePaths }
          : { isDeleteStorage: false };
      await electron.removeNodePackage(selectedNodePackage.id, options);
      modalOnClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setErrorMessage(
        message.replace(
          /^Error invoking remote method 'removeNodePackage': (?:Error: )?/,
          '',
        ),
      );
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <Modal
      modalTitle={t('RemoveThisNode')}
      modalType="alert"
      buttonSaveLabel={isRemoving ? t('RemovingNode') : t('RemoveNode')}
      buttonSaveType="danger"
      isSaveButtonDisabled={!selectedNodePackage || isRemoving}
      modalOnSaveConfig={removeNode}
      modalOnClose={close}
      modalOnCancel={close}
    >
      <RemoveNode
        clients={selectedNodePackage?.services.map(({ node, serviceName }) => ({
          id: node.id,
          name: userNodes?.nodes[node.id]?.spec?.displayName ?? serviceName,
          size: resources[node.id]?.[0]?.disk,
        }))}
        storagePaths={storagePaths}
        keepData={!storagePaths || keepData}
        isRemoving={isRemoving}
        errorMessage={errorMessage}
        onKeepDataChange={setKeepData}
      />
    </Modal>
  );
};
