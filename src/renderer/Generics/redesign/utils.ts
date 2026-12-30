import { NodeStatus } from '../../../common/node.js';
import { type ClientStatusProps, SYNC_STATUS } from './consts';

export const getStatusObject = (
  status: NodeStatus,
  health: ClientStatusProps['health'] = 'connecting',
  updateAvailable = false,
  syncStatus?: ClientStatusProps['syncStatus'],
  history?: string | null,
): ClientStatusProps => {
  return {
    initialSync: history === 'initial',
    catchingUp:
      status === NodeStatus.running &&
      history === 'synced' &&
      (syncStatus ?? health) === 'syncing',
    unavailable: status === NodeStatus.unknown,
    health: status === NodeStatus.running ? health : undefined,
    syncStatus: status === NodeStatus.running ? syncStatus : undefined,
    [SYNC_STATUS.REMOVING]: status === NodeStatus.removing,
    [SYNC_STATUS.STARTING]:
      status === NodeStatus.starting || status === NodeStatus.created,
    [SYNC_STATUS.RUNNING]: status === NodeStatus.running,
    [SYNC_STATUS.STOPPING]: status === NodeStatus.stopping,
    [SYNC_STATUS.STOPPED]: status === NodeStatus.stopped,
    [SYNC_STATUS.UPDATING]: status === NodeStatus.updating,
    updateAvailable,
    error: status.includes('error'),
    synchronized: status === NodeStatus.running && health === 'synced',
  };
};

export const getSyncStatus = (status: ClientStatusProps) => {
  if (status.unavailable) return 'unavailable';
  if (
    status.health &&
    status.health !== 'synced' &&
    status.health !== 'syncing'
  )
    return status.health;
  let syncStatus;
  // console.log('getSyncStatus', status);
  switch (true) {
    // find worst cases first
    case status.error:
      syncStatus = SYNC_STATUS.ERROR;
      break;
    case status.noConnection:
      syncStatus = SYNC_STATUS.NO_CONNECTION;
      break;
    case status.lowPeerCount:
      syncStatus = SYNC_STATUS.LOW_PEER_COUNT;
      break;
    case status.removing:
      syncStatus = SYNC_STATUS.REMOVING;
      break;
    case status.updating:
      syncStatus = SYNC_STATUS.UPDATING;
      break;
    case status.catchingUp:
      syncStatus = SYNC_STATUS.CATCHING_UP;
      break;
    case status.starting:
      syncStatus = SYNC_STATUS.STARTING;
      break;
    case status.stopping:
      syncStatus = SYNC_STATUS.STOPPING;
      break;
    case status.stopped:
      syncStatus = SYNC_STATUS.STOPPED;
      break;
    case status.online:
      syncStatus = SYNC_STATUS.ONLINE;
      break;
    case status.blocksBehind:
      syncStatus = SYNC_STATUS.BLOCKS_BEHIND;
      break;
    case status.synchronized:
      syncStatus = SYNC_STATUS.SYNCHRONIZED;
      break;
    case status.running:
      syncStatus = SYNC_STATUS.INITIALIZING;
      break;
    default:
      syncStatus = SYNC_STATUS.STARTING;
      break;
  }
  // console.log('syncStatus', syncStatus);
  return syncStatus;
};
