import ethereumv1 from '../../common/NodeSpecs/ethereum/ethereum-v1.0.0.json';
import gethv1 from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import { emptyRuntime } from '../../common/health';
import type Node from '../../common/node';

import {
  type UserNodePackages,
  type UserNodes,
  createNode,
  createNodePackage,
} from '../../common/node';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../../common/nodeSpec';
import type {
  NodeLibrary,
  NodePackageLibrary,
} from '../../main/state/nodeLibrary';

export const getSystemFreeDiskSpace = (): number => {
  return 2000;
};

export const getSystemDiskSize = (): number => {
  return 3000;
};

export const getRendererProcessUsage = (): any => {
  return { cpu: 200000, memory: 'high' };
};

export const getMainProcessUsage = (): any => {
  return { cpu: 200000, memory: 'high' };
};

export const getDebugInfo = (): any => {
  return { kindNodeVersion: '0.0.0-zeta' };
};

export const checkSystemHardware = (): string[] => {
  return ['Yo internet no bueno'];
};

// Multi-node
export const getNodes = (): Node[] => {
  return [];
};
export const getUserNodes = (): UserNodes => {
  const node = createNode({
    spec: gethv1 as NodeSpecification,
    runtime: {
      dataDir: 'wherever',
      usage: {
        diskGBs: [],
        memoryBytes: [],
        cpuPercent: [],
        syncedBlock: 0,
      },
    },
  });
  return {
    nodeIds: ['a1'],
    nodes: {
      a1: node,
    },
  };
};
export const getUserNodePackages = (): UserNodePackages => {
  const node = createNodePackage({
    spec: ethereumv1 as NodePackageSpecification,
    runtime: {
      dataDir: 'wherever',
      usage: {
        diskGBs: [],
        memoryBytes: [],
        cpuPercent: [],
        syncedBlock: 0,
      },
    },
  });
  return {
    nodeIds: ['a1'],
    nodes: {
      a1: node,
    },
  };
};
export const addNode = () => {
  const node = createNode({
    spec: gethv1 as NodeSpecification,
    runtime: {
      dataDir: 'wherever',
      usage: {
        diskGBs: [],
        memoryBytes: [],
        cpuPercent: [],
        syncedBlock: 0,
      },
    },
  });
  return node;
};
export const updateNode = () => {
  const node = createNode({
    spec: gethv1 as NodeSpecification,
    runtime: {
      dataDir: 'wherever',
      usage: {
        diskGBs: [],
        memoryBytes: [],
        cpuPercent: [],
        syncedBlock: 0,
      },
    },
  });
  return node;
};
export const removeNode = () => {};
export const removeNodePackage = () => {};
export const startNode = () => {};
export const startNodePackage = () => {};
export const getNodeStartCommand = () => {};
export const stopNode = () => {};
export const stopNodePackage = () => {};
export const openDialogForStorageLocation = () => {};
export const getNodesDefaultStorageLocation = () => '/user/storage/nodes/';
export const getRuntime = async () => emptyRuntime();
export const importLegacySyncHistory = async (): Promise<string[]> => [];
export const onRuntimeChange = () => () => {};
export const resetNodeConfig = () => {};
export const sendNodeLogs = () => {};
export const stopSendingNodeLogs = () => {};

// Node library
export const getNodeLibrary = (): NodeLibrary => {
  return {
    geth: gethv1 as NodeSpecification,
  };
};
export const getNodePackageLibrary = (): NodePackageLibrary => {
  return {
    ethereum: ethereumv1 as NodePackageSpecification,
  };
};
// Settings/Config
export const getSettings = () => {
  return {
    appThemeSetting: 'auto',
  };
};
export const getSetHasSeenSplashscreen = () => true;
export const getSetHasSeenAlphaModal = () => true;
export const getIsPodmanInstalled = () => true;
export const getIsPodmanRunning = () => true;

export const getSystemInfo = () => {};
export const runBenchmark = () => {};

export const setNativeThemeSetting = () => {};
