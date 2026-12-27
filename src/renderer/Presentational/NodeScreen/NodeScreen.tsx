import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { currentSample } from '../../../common/health';
import { NodeStatus } from '../../../common/node';
import Button from '../../Generics/redesign/Button/Button';
import CopyButton from '../../Generics/redesign/CopyButton/CopyButton.js';
import { HeaderButton } from '../../Generics/redesign/HeaderButton/HeaderButton';
import type { NodeAction } from '../../Generics/redesign/consts';
import { getStatusObject } from '../../Generics/redesign/utils.js';
import type { NodeBackgroundId } from '../../assets/images/nodeBackgrounds';
import electron from '../../electronGlobal';
import { useAppDispatch, useAppSelector } from '../../state/hooks';
import { setModalState } from '../../state/modal';
import { selectPackageForNode, selectSelectedNode } from '../../state/node';
import { useGetIsPodmanRunningQuery } from '../../state/settingsService';
import { selectSyncMilestone } from '../../state/syncHistory';

import { logNodeActionError } from '../../utils';

import ContentSingleClient, {
  type SingleNodeContent,
} from '../ContentSingleClient/ContentSingleClient';
import { DevMode } from '../DevMode/DevMode.js';
import {
  backButtonContainer,
  container,
  contentContainer,
  descriptionFont,
  titleFont,
} from './NodeScreen.css';

let alphaModalRendered = false;

const NodeScreen = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const selectedNode = useAppSelector(selectSelectedNode);

  const [sHasSeenAlphaModal, setHasSeenAlphaModal] = useState<boolean>();
  const group = useAppSelector((state) =>
    Object.values(state.runtime.packages).find(
      (pkg) => pkg.clients[selectedNode?.id],
    ),
  );
  const client = group?.clients[selectedNode?.id];
  const syncMilestone = useAppSelector((state) =>
    selectSyncMilestone(state, group?.packageId, group?.network),
  );
  const update = useAppSelector((state) => {
    const id = selectedNode?.id;
    const pkg = selectPackageForNode(state, id);
    return state.runtime.updates[pkg?.id ?? id];
  });
  const samples =
    useAppSelector((state) => state.runtime.resources[selectedNode?.id]) ?? [];
  const latest = currentSample(samples);
  const series = (key: 'cpu' | 'memory' | 'disk') =>
    samples.flatMap((sample) =>
      sample[key] === undefined ? [] : [{ x: sample.at, y: sample[key] }],
    );
  const qIsPodmanRunning = useGetIsPodmanRunningQuery(null, {
    pollingInterval: 15000,
  });
  const isPodmanRunning = !qIsPodmanRunning?.fetching && qIsPodmanRunning?.data;

  const onNodeAction = useCallback(
    (action: NodeAction) => {
      console.log('NodeAction for node: ', action, selectedNode);
      if (selectedNode) {
        if (action === 'start') {
          electron.startNode(selectedNode.id).catch(logNodeActionError);
        } else if (action === 'stop') {
          electron.stopNode(selectedNode.id).catch(logNodeActionError);
        } else if (action === 'logs') {
          // show logs
        } else if (action === 'settings') {
          // show settings
        }
      }
    },
    [selectedNode],
  );

  useEffect(() => {
    const setAlphaModal = async () => {
      const hasSeenAlpha = await electron.getSetHasSeenAlphaModal();
      setHasSeenAlphaModal(hasSeenAlpha || false);
    };
    setAlphaModal();
  }, []);
  // useEffect(() => {
  //   qNodeInfo.refetch();
  // }, [selectedNode]);

  // Will select the Node with the given id, and will only rerender if the given Node data changes
  // https://redux-toolkit.js.org/rtk-query/usage/queries#selecting-data-from-a-query-result
  // const { selectedNode } = useGetNodesQuery(undefined, {
  //   selectFromResult: ({ data }: { data: Node[] }) => {
  //     return {
  //       selectedNode: data?.find((node) => node.id === sSelectedNodeId),
  //     };
  //   },
  // });

  if (sHasSeenAlphaModal === false && !alphaModalRendered) {
    dispatch(
      setModalState({
        isModalOpen: true,
        screen: { route: 'alphaBuild', type: 'info' },
      }),
    );
    alphaModalRendered = true;
  }

  if (!selectedNode) {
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

  const { status, spec } = selectedNode;

  // TODO: make this more flexible for other client specs
  const formatSpec = (info: string | undefined) => {
    if (!info) {
      return '';
    }
    if (info.includes('Consensus') || info.includes('BeaconNode')) {
      return 'Consensus Client';
    }
    if (info.includes('Execution')) {
      return 'Execution Client';
    }
    return info;
  };

  const formatVersion = (version: string | undefined) => {
    if (!version) {
      return t('IdentifyingVersion');
    }

    // At least, return the unformatted version string
    let versionString = version;

    // Don't match -stable or -<commit-hash> that many nodes use
    const genericVersionRegex = /v\d+\.\d+\.\d+(-[alpha|beta|edge]+)?(\.\d+)?/;
    const match = version.match(genericVersionRegex);

    if (match) {
      versionString = match[0];
    }

    return versionString;
  };

  const clientName = spec.specId.replace('-beacon', '');

  const statusObject = getStatusObject(
    update === selectedNode.id ? NodeStatus.updating : status,
    client?.status,
    selectedNode.updateAvailable,
    client?.syncStatus,
    syncMilestone,
  );
  statusObject.updateLocked = !!update;
  const nodeContent: SingleNodeContent = {
    nodeId: selectedNode.id,
    displayName: selectedNode.spec.displayName,
    name: clientName as NodeBackgroundId,
    iconUrl: spec.iconUrl,
    screenType: 'client',
    rpcTranslation: spec.rpcTranslation,
    version: statusObject.stopped
      ? ''
      : formatVersion(client?.reading?.version),
    info: formatSpec(
      spec.category,
      // selectedNode?.config?.configValuesMap?.network ?? '',
    ),
    status: statusObject,
    stats: {
      peers: client?.reading?.peers,
      currentBlock: client?.reading?.current,
      diskUsageGBs: latest?.disk,
    },
    tabsData: {
      cpuPercent: series('cpu'),
      memoryPercent: series('memory'),
      diskUsed: series('disk'),
      diskFree: latest?.freeDisk ?? 0,
      diskTotal:
        latest?.disk === undefined || latest.freeDisk === undefined
          ? 0
          : (latest.totalDisk ?? 0),
    },
    onAction: onNodeAction,
    documentation: spec.documentation,
  };

  return (
    <>
      <div className={backButtonContainer}>
        <HeaderButton
          type="left"
          onClick={() => {
            navigate('/main/nodePackage');
          }}
        />
      </div>
      <ContentSingleClient
        nodeOverview={nodeContent}
        isPodmanRunning={isPodmanRunning}
      />
      <DevMode>
        <p>Controller version: {spec?.version}</p>
        <div style={{ display: 'flex', gap: '10px' }}>
          <span>Active Controller Json</span>
          <CopyButton data={JSON.stringify(selectedNode, null, 2)} />
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <span>Controller Config Json</span>
          <CopyButton data={JSON.stringify(selectedNode.config, null, 2)} />
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <span>Controller Json</span>
          <CopyButton data={JSON.stringify(selectedNode.spec, null, 2)} />
        </div>
      </DevMode>
    </>
  );
};
export default NodeScreen;
