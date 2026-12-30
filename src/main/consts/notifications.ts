export const TIME = Object.freeze({
  SECOND: 1000,
  MINUTE: 60000,
  HOUR: 3600000,
  DAY: 86400000,
  WEEK: 604800000,
  MONTH: 2592000000,
  YEAR: 31536000000,
});

enum STATUS {
  INFO = 'info',
  COMPLETED = 'completed',
  DOWNLOAD = 'download',
  WARNING = 'warning',
}

export interface NotificationProps {
  title: string;
  description: string;
  status: string;
  limit: number;
}

// TODO: replace titles and description with string keys
export const NOTIFICATIONS = Object.freeze({
  INFO: {
    SYNC_COMMITTEE: {
      title: 'Scheduled for Sync Commitee Duty',
      description: 'Validator',
      status: STATUS.INFO,
      limit: 0,
    },
    SLASH_REWARD: {
      title: 'Reward for slashing another validator',
      description: 'Validator',
      status: STATUS.INFO,
      limit: 0,
    },
  },
  COMPLETED: {
    CLIENT_UPDATED: {
      title: 'ClientSuccessfulyUpdatedTitle',
      description: 'ClientSuccessfulyUpdatedDescription',
      status: STATUS.COMPLETED,
      limit: 0,
    },
    CLIENT_CONFIGURATION_VERIFIED: {
      title: 'ClientConfigurationVerifiedTitle',
      description: 'ClientConfigurationVerifiedDescription',
      status: STATUS.COMPLETED,
      limit: 0,
    },
  },
  WARNING: {
    NODE_OPERATION_JOURNAL_DAMAGED: {
      title: 'NodeOperationJournalDamagedTitle',
      description: 'NodeOperationJournalDamagedDescription',
      status: STATUS.WARNING,
      limit: TIME.HOUR,
    },
    NODE_OPERATION_PENDING: {
      title: 'NodeOperationPendingTitle',
      description: 'NodeOperationPendingDescription',
      status: STATUS.WARNING,
      limit: TIME.HOUR,
    },
    LOW_DISK_SPACE: {
      title: 'LowDiskSpaceTitle',
      description: 'LowDiskSpaceDescription',
      status: STATUS.WARNING,
      limit: TIME.DAY,
    },
    CONNECTION_DOWN: {
      title: 'InternetConnectionDownTitle',
      description: 'InternetConnectionDownDescription',
      status: STATUS.WARNING,
      limit: TIME.HOUR,
    },
    P2P_PORTS_CLOSED: {
      title: 'ClosedPortsTitle',
      description: 'ClosedPortsDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
    UNEXPECTED_PORTS_OPEN: {
      title: 'UnexpectedPortsOpenTitle',
      description: 'UnexpectedPortsOpenDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
    CLIENT_UPDATE_ERROR: {
      title: 'ClientUpdateErrorTitle',
      description: 'ClientUpdateErrorDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
    CLIENT_ROLLED_BACK: {
      title: 'ClientRolledBackTitle',
      description: 'ClientRolledBackDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
    CLIENT_UPDATE_NEEDS_REPAIR: {
      title: 'ClientUpdateNeedsRepairTitle',
      description: 'ClientUpdateNeedsRepairDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
    CLIENT_VERSION_KEPT: {
      title: 'ClientVersionKeptTitle',
      description: 'ClientVersionKeptDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
    CLIENT_UPDATE_UNVERIFIED: {
      title: 'ClientUpdateUnverifiedTitle',
      description: 'ClientUpdateUnverifiedDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
    NODE_START_ERROR: {
      title: 'NodeStartErrorTitle',
      description: 'NodeStartErrorDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
    NODE_RUN_ERROR: {
      title: 'NodeRunErrorTitle',
      description: 'NodeRunErrorDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
    NODE_STOP_ERROR: {
      title: 'NodeStopErrorTitle',
      description: 'NodeStopErrorDescription',
      status: STATUS.WARNING,
      limit: 0,
    },
  },
});
