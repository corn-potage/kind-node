import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { currentSample, totalDiskUsage } from '../../../common/health';
import { NodeStatus } from '../../../common/node';
import { getNetwork } from '../../../common/nodeConfig';
import Button from '../../Generics/redesign/Button/Button';
import type { ClientProps, NodeAction } from '../../Generics/redesign/consts';
import { getStatusObject } from '../../Generics/redesign/utils';
import type { NodeBackgroundId } from '../../assets/images/nodeBackgrounds';
import electron from '../../electronGlobal';
// import { useGetNodesQuery } from './state/nodeService';
import { useAppDispatch, useAppSelector } from '../../state/hooks';
import { setModalState } from '../../state/modal';
import {
  selectSelectedNodePackage,
  selectSelectedPackageServices,
} from '../../state/node';
import { useGetIsPodmanRunningQuery } from '../../state/settingsService';
import { selectSyncMilestone, syncKey } from '../../state/syncHistory';
import { logNodeActionError } from '../../utils';
import ContentMultipleClients from '../ContentMultipleClients/ContentMultipleClients';
import type { SingleNodeContent } from '../ContentSingleClient/ContentSingleClient';
import {
  container,
  contentContainer,
  descriptionFont,
  titleFont,
} from './NodePackageScreen.css';

let alphaModalRendered = false;

const NodePackageScreen = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const selectedNodePackage = useAppSelector(selectSelectedNodePackage);
  const services = useAppSelector(selectSelectedPackageServices);
  const [sHasSeenAlphaModal, setHasSeenAlphaModal] = useState<boolean>();
  const health = useAppSelector(
    (state) => state.runtime.packages[selectedNodePackage?.id],
  );
  const update = useAppSelector(
    (state) => state.runtime.updates[selectedNodePackage?.id],
  );
  const resources = useAppSelector((state) => state.runtime.resources);
  const history = useAppSelector((state) =>
    selectSyncMilestone(
      state,
      selectedNodePackage?.id,
      getNetwork(selectedNodePackage?.config?.configValuesMap),
    ),
  );
  const qIsPodmanRunning = useGetIsPodmanRunningQuery(null, {
    pollingInterval: 15000,
  });
  const isPodmanRunning = !qIsPodmanRunning?.fetching && qIsPodmanRunning?.data;
  const onNodeAction = useCallback(
    (action: NodeAction) => {
      console.log('NodeAction for node: ', action, selectedNodePackage);
      if (selectedNodePackage) {
        if (action === 'start') {
          electron
            .startNodePackage(selectedNodePackage.id)
            .catch(logNodeActionError);
        } else if (action === 'stop') {
          electron
            .stopNodePackage(selectedNodePackage.id)
            .catch(logNodeActionError);
        } else if (action === 'logs') {
          // show logs
        } else if (action === 'settings') {
          // show settings
        }
      }
    },
    [selectedNodePackage],
  );

  useEffect(() => {
    const setAlphaModal = async () => {
      const hasSeenAlpha = await electron.getSetHasSeenAlphaModal();
      setHasSeenAlphaModal(hasSeenAlpha || false);
    };
    setAlphaModal();
  }, []);

  if (sHasSeenAlphaModal === false && !alphaModalRendered) {
    dispatch(
      setModalState({
        isModalOpen: true,
        screen: { route: 'alphaBuild', type: 'info' },
      }),
    );
    alphaModalRendered = true;
  }

  if (!selectedNodePackage) {
    // if there is no node selected, prompt user to create a new node
    return (
      <div className={container}>
        <div className={contentContainer}>
          <div className={titleFont}>{t('NoActiveNodes')}</div>
          <div className={descriptionFont}>{t('AddFirstNode')}</div>
          <Button
            label={t('AddNode')}
            variant="icon-left"
            iconId="add"
            type="primary"
            onClick={() => {
              dispatch(
                setModalState({
                  isModalOpen: true,
                  screen: { route: 'addNode', type: 'modal' },
                }),
              );
            }}
          />
        </div>
      </div>
    );
  }

  const { id, status, spec } = selectedNodePackage;
  const network = getNetwork(selectedNodePackage.config?.configValuesMap);
  const updating =
    update ||
    services.find(({ record }) => record?.status === NodeStatus.updating)?.node
      .id;
  const clients: ClientProps[] = [];
  const disk = totalDiskUsage(
    selectedNodePackage.services.map(
      ({ node }) => currentSample(resources[node.id])?.disk,
    ),
  );
  let cpu = 0;
  let memory = 0;
  for (const service of services) {
    const node = service.record;
    if (!node) continue;
    const client = health?.clients[node.id];
    const reading = client?.reading;
    const sample = currentSample(resources[node.id]);
    cpu += sample?.cpu ?? 0;
    memory += sample?.memory ?? 0;
    clients.push({
      id: node.id,
      packageName: spec.specId,
      iconUrl: node.spec.iconUrl,
      name: node.spec.specId,
      displayName: node.spec.displayName,
      version: reading?.version ?? '',
      nodeType: service.serviceName,
      serviceId: service.serviceId,
      issues: client?.issues,
      status: getStatusObject(
        updating === node.id ? NodeStatus.updating : node.status,
        client?.status,
        !updating && node.updateAvailable,
        client?.syncStatus,
        history,
      ),
      stats:
        service.serviceId === 'consensusClient'
          ? {
              currentSlot: reading?.current,
              highestSlot: reading?.target,
              peers: reading?.peers,
            }
          : {
              currentBlock: reading?.current,
              highestBlock: reading?.target,
              peers: reading?.peers,
            },
      resources: node.spec.resources,
    });
  }
  const nodePackageContent: SingleNodeContent = {
    nodeId: id,
    displayName: spec.displayName,
    name: spec.specId as NodeBackgroundId,
    iconUrl: spec.iconUrl,
    screenType: 'nodePackage',
    rpcTranslation: spec.rpcTranslation,
    info: [spec.displayTagline, network].filter(Boolean).join(' '),
    status: getStatusObject(
      updating ? NodeStatus.updating : status,
      health?.status,
      false,
      health?.syncStatus,
      history,
    ),
    stats: {
      diskUsageGBs: disk,
      memoryUsagePercent: memory,
      cpuLoad: cpu,
    },
    onAction: onNodeAction,
    description: spec.description,
    resources: spec.resources,
    documentation: spec.documentation,
  };

  return (
    <ContentMultipleClients
      key={syncKey(id, network)}
      syncKey={syncKey(id, network)}
      clients={clients}
      issues={updating ? undefined : health?.issues}
      nodeContent={nodePackageContent}
      isPodmanRunning={isPodmanRunning}
    />
  );
};
export default NodePackageScreen;
