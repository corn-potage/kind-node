import type si from 'systeminformation';

export type SystemData = si.Systeminformation.StaticData & {
  blockDevices: si.Systeminformation.BlockDevicesData[];
  fsSize: si.Systeminformation.FsSizeData[];
};

export type CheckStorageDetails = {
  folderPath: string;
  freeStorageGBs: number;
};

export type FailSystemRequirements = {
  type:
    | 'OS'
    | 'CpuCores'
    | 'TotalMemory'
    | 'VirtualMachinePlatform'
    | 'CpuArch';
  value: string | number;
  requirement: string | number;
};

export type FailSystemRequirementsData = {
  operatingSystem: 'macOS' | 'Windows' | 'Linux';
  failedRequirements: FailSystemRequirements[];
};

export interface Benchmark {
  type: string;
  timestamp: number;
  results: any;
}

export type PodmanDetails = {
  isInstalled: boolean;
  isRunning?: boolean;
  installedVersion?: string;
  minimumVersionRequired?: string;
  latestVersionAvailable?: string;
  /** The person must update Podman. */
  isOutdated?: boolean;
  isOptionalUpdateAvailable?: boolean;
};

export type FileDownloadProgress = {
  totalBytes: number;
  downloadedBytes: number;
};

export type PodmanInstallMessage = {
  messageId: 'isGrantedPermission';
  value: boolean;
};

export type DebugInfo = {
  platform: string;
  platformRelease: string;
  distro: string;
  release: string;
  arch: string;
  freeMemory: number;
  totalMemory: number;
  podmanVersion: string | undefined;
  kindNodeVersion: string;
};

export type ProcessUsage = {
  memory: Electron.ProcessMemoryInfo;
  cpu: Electron.CPUUsage;
};

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export type LogWithMetadata = {
  message: string;
  level?: LogLevel;
  timestamp?: number;
};

export type NotificationStatus =
  | 'info'
  | 'completed'
  | 'download'
  | 'warning'
  | 'error';

/** A notification as the main process stores it. */
export interface StoredNotification {
  unread: boolean;
  key: string;
  /** Translated title. */
  title: string;
  description: string;
  status: NotificationStatus;
  /** When the event occurred. */
  timestamp: number;
}
