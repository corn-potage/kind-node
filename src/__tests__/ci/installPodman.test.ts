import { execSync } from 'node:child_process';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { isLinux } from '../../main/platform.js';
import {
  PODMAN_MIN_VERSION,
  getInstalledPodmanVersion,
} from '../../main/podman/install/install.js';
import installOnLinux from '../../main/podman/install/installOnLinux.js';
import uninstallOnLinux from '../../main/podman/uninstall/uninstallOnLinux.js';

// Refuse before importing installer modules, which also initialize app state.
vi.hoisted(() => {
  if (process.env.KINDNODE_DISPOSABLE_PODMAN_TEST !== '1') {
    throw new Error(
      'Refusing to uninstall Podman and delete its data outside the disposable Linux test container.',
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

describe(
  'Install and Uninstall Podman',
  { concurrent: false, shuffle: false },
  () => {
    test('If pre-installed, uninstall to test install next', async () => {
      const versionBefore = await getInstalledPodmanVersion();
      if (versionBefore !== undefined) {
        expect(versionBefore).toMatch(versionRegex);
        const resultInstall = await uninstallOnLinux();
        expect(resultInstall).toEqual(true);
        const versionAfter = await getInstalledPodmanVersion();
        expect(versionAfter).toBeUndefined();
      }
    });

    // 180 seconds timeout, dnf/apt update can take a while
    test(
      'Install is successful and returns true',
      { timeout: 180000 },
      async () => {
        const versionBefore = await getInstalledPodmanVersion();
        expect(versionBefore).toBeUndefined();
        const resultInstall = await installOnLinux();
        expect(resultInstall).toEqual(true);
        const versionAfter = await getInstalledPodmanVersion();
        console.log('======= podman version installed: ', versionAfter);
        expect(versionAfter).toMatch(versionRegex);
        expect(versionAfter > PODMAN_MIN_VERSION).toBeTruthy();
      },
    );

    test('Uninstall is successful and returns true', async () => {
      const versionBefore = await getInstalledPodmanVersion();
      expect(versionBefore).toMatch(versionRegex);
      expect(versionBefore > PODMAN_MIN_VERSION).toBeTruthy();
      // expect(versionBefore).toEqual('4.3.1');
      const resultInstall = await uninstallOnLinux();
      expect(resultInstall).toEqual(true);
      const versionAfter = await getInstalledPodmanVersion();
      expect(versionAfter).toBeUndefined();
    });
    // check not installed before
    // version?
    // it('Is successful and returns true', async () => {
    //   const resultInstall = await installPodman();
    //   expect(resultInstall).toEqual(true);
    // });
  },
);
