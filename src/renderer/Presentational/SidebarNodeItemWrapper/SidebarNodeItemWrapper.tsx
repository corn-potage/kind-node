import { type NodePackage, NodeStatus } from '../../../common/node';
import { getNetwork } from '../../../common/nodeConfig';
import { SidebarNodeItem } from '../../Generics/redesign/SidebarNodeItem/SidebarNodeItem';
import { getStatusObject, getSyncStatus } from '../../Generics/redesign/utils';
import { useAppSelector } from '../../state/hooks';
export type SidebarNodeStatus =
  | 'online'
  | 'warning'
  | 'error'
  | 'sync'
  | 'stopped'
  | 'updating';

const STATUS_ONLINE: SidebarNodeStatus = 'online';
const STATUS_WARNING: SidebarNodeStatus = 'warning';
const STATUS_ERROR: SidebarNodeStatus = 'error';
const STATUS_SYNC: SidebarNodeStatus = 'sync';
const STATUS_STOPPED: SidebarNodeStatus = 'stopped';
const STATUS_UPDATING: SidebarNodeStatus = 'updating';

const NODE_SIDEBAR_STATUS_MAP: Record<string, SidebarNodeStatus> = {
  created: STATUS_STOPPED,
  initializing: STATUS_SYNC,
  [NodeStatus.checkingForUpdates]: STATUS_UPDATING,
  downloading: STATUS_UPDATING,
  downloaded: STATUS_STOPPED,
  [NodeStatus.errorDownloading]: STATUS_ERROR,
  updating: STATUS_UPDATING,
  extracting: STATUS_UPDATING,
  [NodeStatus.readyToStart]: STATUS_STOPPED,
  starting: STATUS_SYNC,
  running: STATUS_SYNC,
  stopping: STATUS_SYNC,
  removing: STATUS_SYNC,
  stopped: STATUS_STOPPED,
  lowPeerCount: STATUS_WARNING,
  synchronized: STATUS_ONLINE,
  noConnection: STATUS_ERROR,
  [NodeStatus.errorRunning]: STATUS_ERROR,
  [NodeStatus.errorStarting]: STATUS_ERROR,
  [NodeStatus.errorStopping]: STATUS_ERROR,
  catchingUp: STATUS_SYNC,
  connecting: STATUS_SYNC,
  stalled: STATUS_WARNING,
  degraded: STATUS_WARNING,
  unknown: STATUS_WARNING,
  unavailable: STATUS_WARNING,
  error: STATUS_ERROR,
};

export interface SidebarNodeItemWrapperProps {
  /**
   * Which icon?
   */
  id?: string;
  /**
   * What's the status?
   */
  status?: SidebarNodeStatus;
  /**
   * Optional click handler
   */
  onClick?: () => void;
  /**
   * Is the node selected?
   */
  selected?: boolean;
  node: NodePackage;
}

export const SidebarNodeItemWrapper = ({
  onClick,
  selected,
  id,
  node,
}: SidebarNodeItemWrapperProps) => {
  const { spec, status } = node;
  const health = useAppSelector((state) => state.runtime.packages[node.id]);
  const updating = useAppSelector((state) => state.runtime.updates[node.id]);
  const nodeStatus = getStatusObject(
    updating ? NodeStatus.updating : status,
    health?.status,
  );
  const sidebarStatus = NODE_SIDEBAR_STATUS_MAP[getSyncStatus(nodeStatus)];

  return (
    <SidebarNodeItem
      // temp fix
      key={spec.specId || id}
      iconId={spec.specId?.replace('-beacon', '')}
      title={spec.displayName}
      iconUrl={spec.iconUrl}
      info={getNetwork(node?.config?.configValuesMap)}
      status={sidebarStatus}
      selected={selected}
      onClick={onClick}
    />
  );
};
