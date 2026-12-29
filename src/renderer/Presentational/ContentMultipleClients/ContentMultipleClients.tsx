import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { HealthIssue } from '../../../common/health';
import { ClientCard } from '../../Generics/redesign/ClientCard/ClientCard';
import { Header } from '../../Generics/redesign/Header/Header';
import { HeaderMetrics } from '../../Generics/redesign/HeaderMetrics/HeaderMetrics';
import { HorizontalLine } from '../../Generics/redesign/HorizontalLine/HorizontalLine';
import LabelValues from '../../Generics/redesign/LabelValues/LabelValues';
import { Message } from '../../Generics/redesign/Message/Message';
import { WalletPrompt } from '../../Generics/redesign/WalletPrompt/WalletPrompt';
import type {
  ClientProps,
  NodeOverviewProps,
} from '../../Generics/redesign/consts';
import { useAppDispatch } from '../../state/hooks';
import { updateSelectedNodeId } from '../../state/node';
import type { SingleNodeContent } from '../ContentSingleClient/ContentSingleClient';
import {
  clientCardsContainer,
  container,
  promptContainer,
  resourcesContainer,
  sectionDescription,
  sectionTitle,
} from './contentMultipleClients.css';

type ContentProps = {
  syncKey?: string;
  issues?: HealthIssue[];
  clients: ClientProps[];
  nodeContent: SingleNodeContent | undefined;
  isPodmanRunning: boolean;
};
const ContentMultipleClients = (props: ContentProps) => {
  if (!props.clients.length || !props.nodeContent) return null;
  return (
    <ClientContent
      key={props.syncKey ?? props.nodeContent.nodeId}
      {...props}
      nodeContent={props.nodeContent}
    />
  );
};
const ClientContent = (
  props: ContentProps & { nodeContent: SingleNodeContent },
) => {
  const { clients, nodeContent, isPodmanRunning } = props;
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { t } = useTranslation();

  // TODO: Come up with a better name for this component..
  /* TODO: maybe a "provider" wrapper/manager to fetch data and handle states */

  const initialWalletDismissedState =
    localStorage.getItem('walletDismissed') === 'true';
  const dismissalKey = `${props.syncKey ?? nodeContent.nodeId}:dismissed`;
  const initialSyncMessageDismissedState =
    localStorage.getItem(dismissalKey) === 'true';
  const [walletDismissed, setWalletDismissed] = useState<boolean>(
    initialWalletDismissedState,
  );
  const [initialSyncMessageDismissed, setinitialSyncMessageDismissed] =
    useState<boolean>(initialSyncMessageDismissedState);

  const onDismissClick = useCallback(() => {
    setWalletDismissed(true);
    localStorage.setItem('walletDismissed', 'true');
  }, []);

  const onSetupClick = useCallback(() => {
    // TODO: open wallet screen
    onDismissClick();
  }, [onDismissClick]);

  const resourceData = useMemo(() => {
    const resourceData: { title: string; items: any[] } = {
      title: t('MoreResources'),
      items: [],
    };

    clients.forEach((client) => {
      const clientResource = client?.resources;
      if (clientResource) {
        resourceData.items.push({
          sectionTitle: client.displayName,
          items: client.resources,
        });
      }
    });

    const nodePackageResource = nodeContent?.resources;
    if (nodePackageResource) {
      resourceData.items.push({
        sectionTitle: `${nodeContent.displayName} ${t('Node')}`,
        items: nodePackageResource,
      });
    }

    return resourceData;
  }, [clients, t, nodeContent]);

  const renderPrompt = () => {
    if (props.issues?.length)
      return (
        <Message
          type="warning"
          title={t('HealthAdvice')}
          description={props.issues
            .map((issue) => t(`healthAdvice.${issue}`))
            .join(' ')}
        />
      );
    if (nodeContent?.status?.synchronized && !walletDismissed) {
      return (
        <WalletPrompt
          onSetupClick={onSetupClick}
          onDismissClick={onDismissClick}
        />
      );
    }
    if (
      nodeContent?.status?.initialSync &&
      nodeContent.status.health === 'syncing' &&
      !initialSyncMessageDismissed
    ) {
      return (
        <Message
          type="info"
          title={t('InitialSyncStarted')}
          description={t('InitialSyncDescription')}
          onClick={() => {
            localStorage.setItem(dismissalKey, 'true');
            setinitialSyncMessageDismissed(true);
          }}
        />
      );
    }
    return null;
  };

  const nodeOverview = useMemo(() => {
    if (!nodeContent) {
      return {};
    }
    const nodeOverview: NodeOverviewProps = {
      name: nodeContent.name,
      nodeId: nodeContent.nodeId,
      title: `${nodeContent.displayName} ${t('Node')}`,
      iconUrl: nodeContent.iconUrl,
      info: nodeContent.info ?? '',
      screenType: 'nodePackage',
      status: nodeContent.status ?? {},
      stats: nodeContent.stats ?? {},
      description: nodeContent.description ?? '',
      onAction: nodeContent.onAction,
      rpcTranslation: 'eth-l1', // todo
    };
    return nodeOverview;
  }, [
    JSON.stringify(nodeContent?.nodeId),
    JSON.stringify(nodeContent?.status),
    JSON.stringify(nodeContent?.stats),
  ]);

  const handleClientClick = useCallback(
    (clientId: string | undefined) => {
      console.log('ContentMultipleClients client on click!', clientId);
      dispatch(updateSelectedNodeId(clientId));
      navigate('/main/node');
    },
    [dispatch, navigate],
  );

  return (
    <div className={container}>
      <Header
        nodeOverview={nodeOverview as NodeOverviewProps}
        isPodmanRunning={isPodmanRunning}
      />
      <HorizontalLine type="content" />
      <HeaderMetrics {...(nodeOverview as NodeOverviewProps)} />
      <HorizontalLine type="content" />
      <div className={promptContainer}>{renderPrompt()}</div>
      <div className={sectionTitle}>
        {clients.length > 1 ? t('Clients') : t('Client')}
      </div>
      <div className={clientCardsContainer}>
        {clients.map((client) => {
          if (!client || !client.id) return null;
          return (
            <ClientCard
              key={client.id}
              single={clients.length === 1}
              {...client}
              onClick={() => handleClientClick(client.id)}
            />
          );
        })}
      </div>
      <HorizontalLine type="content" />
      <div className={sectionTitle}>{t('About')}</div>
      <div className={sectionDescription}>
        <p>{nodeContent?.description}</p>
      </div>
      <div className={resourcesContainer}>
        <LabelValues {...resourceData} column />
      </div>
    </div>
  );
};
export default ContentMultipleClients;
