import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { NodePackageSpecification } from '../../../common/nodeSpec';
import type {
  NodeLibrary,
  NodePackageLibrary,
} from '../../../main/state/nodeLibrary';
import { Message } from '../../Generics/redesign/Message/Message';
import { Modal } from '../../Generics/redesign/Modal/Modal';
import electron from '../../electronGlobal';
import { useGetPodmanDetailsQuery } from '../../state/settingsService';
import AddNodeStepperModal from '../AddNodeStepper/AddNodeStepperModal';
import { arePodmanRequirementsMet } from '../AddNodeStepper/podmanRequirements';
import { useCreateNode } from '../AddNodeStepper/useCreateNode';
import { type ModalConfig, modalOnChangeConfig } from './modalUtils';

type Props = {
  modalOnClose: () => void;
};

export const AddNodeModal = ({ modalOnClose }: Props) => {
  const [modalConfig, setModalConfig] = useState<ModalConfig>({});
  const [sSelectedNodePackageSpec, setSelectedNodePackageSpec] =
    useState<NodePackageSpecification>();
  const [isSaveButtonDisabled, setIsSaveButtonDisabled] =
    useState<boolean>(false);
  const [step, setStep] = useState(0);
  const [sNodeLibrary, setNodeLibrary] = useState<NodeLibrary>();
  const [sNodePackageLibrary, setNodePackageLibrary] =
    useState<NodePackageLibrary>();
  const { submit, creating, error, clearError } = useCreateNode(
    sNodeLibrary,
    sNodePackageLibrary,
  );
  const { t } = useTranslation();

  // useEffect(() => {}, []);

  useEffect(() => {
    const fetchNodeLibrarys = async () => {
      const nodePackageLibrary: NodePackageLibrary =
        await electron.getNodePackageLibrary();
      setNodePackageLibrary(nodePackageLibrary);
      const nodeLibrary: NodeLibrary = await electron.getNodeLibrary();
      setNodeLibrary(nodeLibrary);
    };
    fetchNodeLibrarys();
  }, []);

  const qPodmanDetails = useGetPodmanDetailsQuery(null, {
    pollingInterval: 15000,
  });
  const podmanDetails = qPodmanDetails?.data;

  useEffect(() => {
    if (modalConfig?.node && sNodePackageLibrary?.[modalConfig.node]) {
      setSelectedNodePackageSpec(sNodePackageLibrary?.[modalConfig.node]);
      console.log(
        'Node selected and node spec found: ',
        sNodePackageLibrary?.[modalConfig.node],
      );
    }
    console.log('modalConfig useEffect. node', modalConfig.node);
  }, [modalConfig, sNodePackageLibrary]);

  let modalTitle = '';
  switch (step) {
    case 0:
      modalTitle = t('AddYourFirstNode');
      break;
    case 1:
      if (sSelectedNodePackageSpec) {
        modalTitle = t('LaunchAVarNode', {
          nodeName: sSelectedNodePackageSpec.displayName,
        });
      } else {
        modalTitle = t('LaunchAnEthereumNode');
      }
      break;
    case 2:
      modalTitle = t('NodeRequirements');
      break;
    case 3:
      modalTitle = t('PodmanInstallation');
      break;
    default:
  }

  const isPodmanRequirementsMet = arePodmanRequirementsMet(podmanDetails);
  const startNode = (step === 2 || step === 3) && isPodmanRequirementsMet;
  const buttonSaveLabel = startNode ? t('StartNode') : t('Continue');
  const buttonCancelLabel = step === 0 ? t('Cancel') : t('Back');
  const buttonSaveVariant = startNode ? 'icon-left' : 'text';

  const modalOnSaveConfig = (updatedConfig?: ModalConfig) =>
    submit(updatedConfig ?? modalConfig, modalOnClose);

  const disableSaveButton = useCallback((value: boolean) => {
    setIsSaveButtonDisabled(value);
  }, []);

  const onCancel = () => {
    if (creating) return;
    clearError();
    if (step === 0) {
      modalOnClose();
    } else {
      setStep(step - 1);
      // set button to enable when podman isn't running/installed, but user goes back
      if (step === 1 || step === 3) {
        setIsSaveButtonDisabled(false);
      }
    }
  };

  const onSave = () => {
    if (creating) return;
    if (step < 2 || (step === 2 && !isPodmanRequirementsMet)) setStep(step + 1);
    else void modalOnSaveConfig();
  };

  const onSetPodmanInstallDone = () => {
    // refetch podman details to verify podman is installed
    //  which will allow the user to continue.
    //  This is faster than waiting for the qPodmanDetails polling
    qPodmanDetails?.refetch();
  };

  return (
    <Modal
      modalTitle={modalTitle}
      modalStyle="addNode"
      buttonSaveLabel={buttonSaveLabel}
      buttonSaveVariant={buttonSaveVariant}
      buttonSaveIcon="play"
      buttonCancelLabel={buttonCancelLabel}
      modalOnSaveConfig={onSave}
      modalOnClose={() => {
        if (!creating) modalOnClose();
      }}
      modalOnCancel={onCancel}
      isCancelButtonDisabled={creating}
      isSaveButtonDisabled={creating || isSaveButtonDisabled}
    >
      <>
        {error && (
          <div role="alert">
            <Message type="error" title={error} />
          </div>
        )}
        <AddNodeStepperModal
          step={step}
          nodeLibrary={sNodeLibrary}
          nodePackageLibrary={sNodePackageLibrary}
          setPodmanInstallDone={onSetPodmanInstallDone}
          modal
          modalConfig={modalConfig}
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
      </>
    </Modal>
  );
};
