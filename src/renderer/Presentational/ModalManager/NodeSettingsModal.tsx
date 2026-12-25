import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../../Generics/redesign/Modal/Modal';
import electron from '../../electronGlobal';
import { settingsError } from '../NodeSettings/NodeSettings.css';
import NodeSettingsWrapper from '../NodeSettings/NodeSettingsWrapper';
import { type ModalConfig, modalOnChangeConfig } from './modalUtils';

type Props = {
  modalOnClose: () => void;
};

export const NodeSettingsModal = ({ modalOnClose }: Props) => {
  const [modalConfig, setModalConfig] = useState<ModalConfig>({});
  const [isSaveButtonDisabled, setIsSaveButtonDisabled] = useState(false);
  const { t } = useTranslation();
  const modalTitle = t('NodeSettings');
  const buttonSaveLabel = t('SaveChanges');

  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string>();

  const modalOnSaveConfig = async (updatedConfig: ModalConfig | undefined) => {
    const { settingsConfig, selectedNode } =
      updatedConfig || (modalConfig as ModalConfig);

    if (settingsConfig && selectedNode) {
      await electron.updateNode(selectedNode.id, {
        config: settingsConfig,
      });
    }
  };

  // The dialog only closes once the main process has saved the settings.
  const saveAndClose = async () => {
    if (isSaving) return;
    setErrorMessage(undefined);
    setIsSaving(true);
    try {
      await modalOnSaveConfig(undefined);
      modalOnClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setErrorMessage(
        message.replace(
          /^Error invoking remote method 'updateNode': (?:Error: )?/,
          '',
        ),
      );
    } finally {
      setIsSaving(false);
    }
  };

  const disableSaveButton = useCallback((value: boolean) => {
    setIsSaveButtonDisabled(value);
  }, []);

  return (
    <Modal
      modalTitle={modalTitle}
      modalStyle="nodeSettings"
      buttonSaveLabel={buttonSaveLabel}
      modalOnSaveConfig={saveAndClose}
      modalOnClose={modalOnClose}
      modalOnCancel={modalOnClose}
      isSaveButtonDisabled={isSaveButtonDisabled || isSaving}
    >
      {errorMessage ? (
        <div role="alert" className={settingsError}>
          <p>{t('SaveNodeSettingsFailed')}</p>
          <p>{errorMessage}</p>
        </div>
      ) : (
        <></>
      )}
      <NodeSettingsWrapper
        modalOnChangeConfig={(config, save) => {
          modalOnChangeConfig(
            config,
            modalConfig,
            setModalConfig,
            save,
            modalOnSaveConfig,
          );
        }}
        disableSaveButton={disableSaveButton}
      />
    </Modal>
  );
};
