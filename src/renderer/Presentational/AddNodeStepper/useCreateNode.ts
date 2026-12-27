import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AddNodePackageNodeService } from '../../../main/nodePackageManager';
import type {
  NodeLibrary,
  NodePackageLibrary,
} from '../../../main/state/nodeLibrary';
import electron from '../../electronGlobal';
import { useAppDispatch } from '../../state/hooks';
import { updateSelectedNodePackageId } from '../../state/node';
import { recordInitialSync } from '../../state/syncHistory';
import { logNodeActionError } from '../../utils';
import type { AddNodeConfigurationValues } from '../AddNodeConfiguration/AddNodeConfiguration';
import { mergePackageAndClientConfigValues } from '../AddNodeConfiguration/mergePackageAndClientConfigValues';

type Setup = AddNodeConfigurationValues & { node?: string };

const createPackage = async (
  {
    node,
    clientSelections,
    clientConfigValues,
    storageLocation,
    nodePackageConfigValues,
  }: Setup,
  nodeLibrary?: NodeLibrary,
  packageLibrary?: NodePackageLibrary,
) => {
  const nodePackageSpec = node && packageLibrary?.[node];
  if (!nodePackageSpec || !nodeLibrary || !clientSelections)
    throw new Error('Missing package or client configuration');
  const services: AddNodePackageNodeService[] = [];

  for (const [serviceId, selectOption] of Object.entries(clientSelections)) {
    const clientId = selectOption.value;
    const serviceNodeSpec =
      nodeLibrary?.[clientId] ?? nodeLibrary?.[`${clientId}-beacon`];
    if (!serviceNodeSpec) {
      console.error(
        'No service node spec found when finishing add node flow.',
        serviceId,
        clientId,
      );
      throw new Error(
        'No service node spec found when finishing add node flow.',
      );
    }
    const serviceDefinition = nodePackageSpec.execution.services.find(
      (service) => service.serviceId === serviceId,
    );
    const mergedPackageAndClientConfigValues =
      mergePackageAndClientConfigValues({
        nodePackageSpec,
        nodePackageConfigValues:
          nodePackageConfigValues?.[nodePackageSpec.specId],
        clientConfigValues: clientConfigValues?.[clientId],
        serviceId,
      });
    services.push({
      serviceId,
      serviceName: serviceDefinition?.name ?? serviceId,
      spec: serviceNodeSpec,
      initialConfigValues: mergedPackageAndClientConfigValues,
    });
  }
  const { node: nodePackage } = await electron.addNodePackage(
    nodePackageSpec,
    services,
    {
      storageLocation,
      configValues: nodePackageConfigValues?.[nodePackageSpec.specId],
    },
  );

  return nodePackage;
};

export const useCreateNode = (
  nodeLibrary?: NodeLibrary,
  packageLibrary?: NodePackageLibrary,
) => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  const pending = useRef(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const submit = async (config: Setup, done: () => void) => {
    if (pending.current) return;
    pending.current = true;
    setCreating(true);
    setError('');
    let pkg;
    try {
      pkg = await createPackage(config, nodeLibrary, packageLibrary);
    } catch (err) {
      logNodeActionError(err);
      setError(t('NodeCreationFailed'));
      pending.current = false;
      setCreating(false);
      return;
    }
    recordInitialSync(
      pkg.id,
      pkg.config?.configValuesMap?.network ?? 'Mainnet',
    );
    dispatch(updateSelectedNodePackageId(pkg.id));
    electron.startNodePackage(pkg.id).catch(logNodeActionError);
    done();
  };
  return { creating, error, submit, clearError: () => setError('') };
};
