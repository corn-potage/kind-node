import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../../Generics/redesign/Modal/Modal';
import electron from '../../electronGlobal';
import { useAppDispatch } from '../../state/hooks';
import { setModalState } from '../../state/modal';
import ResetConfigWrapper from '../ResetConfigModal/ResetConfigWrapper';
import { type ModalConfig, modalOnChangeConfig } from './modalUtils';

type Props = {
  modalOnClose: () => void;
};

export const ResetConfigModal = ({ modalOnClose }: Props) => {
  const [modalConfig, setModalConfig] = useState<ModalConfig>({});
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  const modalTitle = t('ResetNodeSettingsQuestion');
  const buttonSaveLabel = t('ResetNodeSettingsModal');
  const buttonSaveType = 'danger';

  const modalOnSaveConfig = async (updatedConfig: ModalConfig | undefined) => {
    const { selectedNode } = updatedConfig || (modalConfig as ModalConfig);

    if (!selectedNode) return;
    setSaving(true);
    try {
      await electron.resetNodeConfig(selectedNode.id);
      modalOnClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  const onCancel = () => {
    dispatch(
      setModalState({
        isModalOpen: true,
        screen: { route: 'nodeSettings', type: 'modal' },
      }),
    );
  };

  return (
    <Modal
      isSaveButtonDisabled={saving}
      modalTitle={modalTitle}
      modalType="alert"
      buttonSaveLabel={buttonSaveLabel}
      buttonSaveType={buttonSaveType}
      modalOnSaveConfig={modalOnSaveConfig}
      modalOnClose={modalOnClose}
      modalOnCancel={onCancel}
    >
      {failed && <div role="alert">{t('ResetNodeSettingsFailed')}</div>}
      <ResetConfigWrapper
        modalOnChangeConfig={(config, save) => {
          modalOnChangeConfig(
            config,
            modalConfig,
            setModalConfig,
            save,
            modalOnSaveConfig,
          );
        }}
      />
    </Modal>
  );
};
