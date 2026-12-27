// This component could be made into a Generic "FullScreenStepper" component
// Just make sure to always render each child so that children component state isn't cleard
import { useCallback, useEffect, useReducer, useState } from 'react';
import { Message } from '../../Generics/redesign/Message/Message';
import { useCreateNode } from './useCreateNode';

import type { SystemRequirements } from '../../../common/systemRequirements';
import type {
  NodeLibrary,
  NodePackageLibrary,
} from '../../../main/state/nodeLibrary';
import ContentWithSideArt from '../../Generics/redesign/ContentWithSideArt/ContentWithSideArt';
import Stepper from '../../Generics/redesign/Stepper/Stepper';
import electron from '../../electronGlobal';
import AddNode, { type AddNodeValues } from '../AddNode/AddNode';
import { mergeObjectReducerWithReset } from '../AddNodeConfiguration/deepMerge.js';
import NodeRequirements from '../NodeRequirements/NodeRequirements';
import PodmanInstallation from '../PodmanInstallation/PodmanInstallation';
import { componentContainer, container } from './addNodeStepper.css';
import { mergeSystemRequirements } from './mergeNodeRequirements';

import { useTheme } from '../../ThemeManager.js';
import onboarding1Dm from '../../assets/images/artwork/onboarding-01-Dm.png';
import onboarding1Lm from '../../assets/images/artwork/onboarding-01-Lm.png';
import onboarding2Dm from '../../assets/images/artwork/onboarding-02-Dm.png';
import onboarding2Lm from '../../assets/images/artwork/onboarding-02-Lm.png';
import onboarding3Dm from '../../assets/images/artwork/onboarding-03-Dm.png';
import onboarding3Lm from '../../assets/images/artwork/onboarding-03-Lm.png';
import AddNodeConfiguration, {
  type AddNodeConfigurationValues,
} from '../AddNodeConfiguration/AddNodeConfiguration';
export interface AddNodeStepperProps {
  modal?: boolean;
  onChange: (newValue: 'done' | 'cancel') => void;
}

const TOTAL_STEPS = 4;

const AddNodeStepper = ({ onChange, modal = false }: AddNodeStepperProps) => {
  const [sStep, setStep] = useState<number>(0);
  const [sDisabledSaveButton, setDisabledSaveButton] = useState<boolean>(true);
  const [sNodeLibrary, setNodeLibrary] = useState<NodeLibrary>();
  const [sNodePackageLibrary, setNodePackageLibrary] =
    useState<NodePackageLibrary>();
  const { submit, creating, error, clearError } = useCreateNode(
    sNodeLibrary,
    sNodePackageLibrary,
  );
  const { isDarkTheme } = useTheme();

  const [sNodeClientsAndSettings, setNodeClientsAndSettings] =
    useState<AddNodeConfigurationValues>();
  const [sNodeRequirements, setEthereumNodeRequirements] =
    useState<SystemRequirements>();
  const [sNodeStorageLocation, setNodeStorageLocation] = useState<string>();
  const [tempConfigValues, setTemporaryClientConfigValues] = useReducer(
    mergeObjectReducerWithReset,
    {},
  );
  const [selectedNode, setSelectedNode] = useState<string>('');

  // Load ALL node spec's when AddNodeStepper is created
  //  This can later be optimized to only retrieve NodeSpecs as needed
  useEffect(() => {
    const fetchNodeLibrarys = async () => {
      const nodeLibrary: NodeLibrary = await electron.getNodeLibrary();
      setNodeLibrary(nodeLibrary);
      const nodePackageLibrary: NodePackageLibrary =
        await electron.getNodePackageLibrary();
      setNodePackageLibrary(nodePackageLibrary);
    };
    fetchNodeLibrarys();
  }, []);

  const onChangePodmanInstall = useCallback((newValue: string) => {
    console.log('onChangePodmanInstall newValue ', newValue);
    setDisabledSaveButton(false);
    if (newValue === 'done') {
      setDisabledSaveButton(false);
    }
  }, []);

  const onChangeAddNode = useCallback(
    (newValue: AddNodeValues) => {
      console.log('onChangeAddNode newValue ', newValue);
      const id = newValue.node?.specId;
      if (typeof id !== 'string') return;
      let nodeReqs;

      if (newValue?.node) {
        const newNodeSpecId = id;
        if (sNodePackageLibrary) {
          nodeReqs = sNodePackageLibrary?.[newNodeSpecId]?.systemRequirements;
        }
      }
      setSelectedNode(id);
      if (selectedNode !== id) {
        setNodeClientsAndSettings(undefined);
        setTemporaryClientConfigValues({ payload: { reset: true } });
      }
      try {
        if (nodeReqs) {
          setEthereumNodeRequirements(nodeReqs);
        } else {
          throw new Error(
            `Node requirements undefined for ${JSON.stringify(newValue)}`,
          );
        }
      } catch (e) {
        console.error(e);
      }
    },
    [sNodePackageLibrary, selectedNode],
  );

  const onStep = (newValue: string) => {
    if (creating) return;
    clearError();
    if (newValue === 'next') {
      // = sign because sStep index starts at 0
      if (sStep + 1 >= TOTAL_STEPS) {
        void submit({ ...sNodeClientsAndSettings, node: selectedNode }, () =>
          onChange('done'),
        );
      } else {
        setStep(sStep + 1);
      }
    } else if (newValue === 'previous') {
      if (sStep - 1 < 0) {
        // cancelled
        onChange('cancel');
      } else {
        setStep(sStep - 1);
      }
    }
  };

  const onChangeAddNodeConfiguration = useCallback(
    (newValue: AddNodeConfigurationValues) => {
      setNodeClientsAndSettings(newValue);
      const reqs: SystemRequirements[] = [];

      if (!sNodeLibrary) {
        // todo: handle
        console.error('No sNodeLibrary found.');
        return;
      }
      if (newValue?.clientSelections) {
        for (const [serviceId, selectOption] of Object.entries(
          newValue?.clientSelections,
        )) {
          console.log(`${serviceId}: ${selectOption}`);
          const clientId = selectOption.value;
          if (sNodeLibrary?.[clientId]?.systemRequirements) {
            reqs.push(
              sNodeLibrary[clientId].systemRequirements as SystemRequirements,
            );
          }
        }
      }
      try {
        const mergedReqs = mergeSystemRequirements(reqs);
        console.log('mergedReqs: ', mergedReqs);
        setEthereumNodeRequirements(mergedReqs);
      } catch (e) {
        console.error(e);
      }

      // save storage location (and other settings)
      setNodeStorageLocation(newValue.storageLocation);
    },
    [sNodeLibrary],
  );

  const getStepScreen = () => {
    let stepScreen = null;
    let stepImage = isDarkTheme ? onboarding1Dm : onboarding1Lm;
    switch (sStep) {
      case 0:
        stepScreen = (
          <AddNode
            onChange={onChangeAddNode}
            nodePackageLibrary={sNodePackageLibrary}
          />
        );
        break;
      case 1:
        stepScreen = (
          <AddNodeConfiguration
            nodeLibrary={sNodeLibrary}
            nodePackageLibrary={sNodePackageLibrary}
            nodeId={selectedNode}
            storageDetails={sNodeClientsAndSettings?.storageDetails}
            onChange={onChangeAddNodeConfiguration}
            tempConfigValues={tempConfigValues}
            setTemporaryClientConfigValues={setTemporaryClientConfigValues}
          />
        );
        stepImage = isDarkTheme ? onboarding1Dm : onboarding1Lm;
        break;
      case 2:
        stepScreen = (
          <NodeRequirements
            nodeRequirements={sNodeRequirements}
            nodeStorageLocation={sNodeStorageLocation}
          />
        );
        stepImage = isDarkTheme ? onboarding2Dm : onboarding2Lm;
        break;
      case 3:
        stepScreen = (
          <PodmanInstallation
            onChange={onChangePodmanInstall}
            disableSaveButton={setDisabledSaveButton}
          />
        );
        stepImage = isDarkTheme ? onboarding3Dm : onboarding3Lm;
        break;
      default:
    }

    return (
      <ContentWithSideArt modal={modal} graphic={stepImage}>
        {stepScreen}
      </ContentWithSideArt>
    );
  };

  return (
    <div className={container}>
      <div className={componentContainer}>
        <div style={{ height: '100%' }}>{getStepScreen()}</div>
      </div>
      {error && (
        <div role="alert">
          <Message type="error" title={error} />
        </div>
      )}
      <Stepper
        disabledPreviousButton={creating}
        step={sStep}
        onChange={onStep}
        disabledSaveButton={
          creating ||
          (sStep === 1 && sNodeClientsAndSettings?.isNetworkUnsupported) ||
          (sStep === 3 && sDisabledSaveButton)
        }
      />
    </div>
  );
};

export default AddNodeStepper;
