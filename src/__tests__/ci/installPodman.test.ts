import { execSync } from 'node:child_process';
import { gte } from 'semver';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { isLinux } from '../../main/platform.js';
import {
  PODMAN_MIN_VERSION,
  getInstalledPodmanVersion,
} from '../../main/podman/install/install.js';
import installOnLinux from '../../main/podman/install/installOnLinux.js';

// Refuse before importing installer modules, which also initialize app state.
vi.hoisted(() => {
  if (process.env.KINDNODE_DISPOSABLE_PODMAN_TEST !== '1') {
    throw new Error(
      'Refusing to install Podman outside the disposable Linux test container.',
    );
  }
});

beforeAll(() => {
  if (!isLinux()) {
    throw new Error('This test suite is only for Linux');
  }
});

vi.mock('../../main/logger.js', () => {
  return {
    default: {
      info: vi.fn((msg: string) => {
        console.log(msg);
      }),
      error: vi.fn((msg: string) => {
        console.log(msg);
      }),
    },
    autoUpdateLogger: vi.fn(),
  };
});

vi.mock('../../main/execHelper.js', () => {
  return {
    execAwait: vi.fn((command: string) => {
      return execSync(command);
    }),
  };
});

vi.mock('electron', () => {
  return {
    app: {
      getAppPath: vi.fn(() => {
        return '/we/out/here/kind-node';
      }),
      getPath: vi.fn((pathName: string) => {
        return pathName;
      }),
      isPackaged: false,
      on: vi.fn(),
      getName: () => 'KindNode',
    },
    powerMonitor: {
      isOnBatteryPower: vi.fn(),
    },
    autoUpdater: vi.fn(),
    nativeTheme: {
      on: vi.fn(),
    },
  };
});
vi.mock('../../main/i18nMain', () => {
  return {
    default: {
      getFixedT: vi.fn(() => (key: string) => key),
    },
  };
});

const versionRegex = /(\d+\.\d+\.\d+)/;

describe('Install Podman', { concurrent: false, shuffle: false }, () => {
  // 180 seconds timeout, dnf/apt update can take a while
  test(
    'Install is successful and returns true',
    { timeout: 180000 },
    async () => {
      const versionBefore = await getInstalledPodmanVersion();
      if (versionBefore) {
        expect(gte(versionBefore, PODMAN_MIN_VERSION)).toBe(true);
        return;
      }
      const resultInstall = await installOnLinux();
      expect(resultInstall).toEqual(true);
      const versionAfter = await getInstalledPodmanVersion();
      console.log('======= podman version installed: ', versionAfter);
      expect(versionAfter).toMatch(versionRegex);
      expect(gte(versionAfter, PODMAN_MIN_VERSION)).toBeTruthy();
    },
  );
});
