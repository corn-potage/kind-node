import { app } from 'electron';
import { afterEach, expect, test, vi } from 'vitest';
import { applicationLifecycle } from '../../main/applicationLifecycle';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    app: Object.assign(new EventEmitter(), {
      getAppPath: () => '/test',
      getName: () => 'KindNode',
    }),
  };
});
vi.mock('electron-extension-installer', () => ({}));
vi.mock('../../main/applicationLifecycle', () => ({
  applicationLifecycle: { requestQuit: vi.fn(async () => {}) },
}));
vi.mock('../../main/corsMiddleware', () => ({}));
vi.mock('../../main/cronJobs', () => ({}));
vi.mock('../../main/history/recorder', () => ({}));
vi.mock('../../main/i18nMain', () => ({}));
vi.mock('../../main/ipc', () => ({}));
vi.mock('../../main/logger', () => ({ default: { info: vi.fn() } }));
vi.mock('../../main/menu', () => ({}));
vi.mock('../../main/messenger', () => ({}));
vi.mock('../../main/monitor', () => ({}));
vi.mock('../../main/nodeManager', () => ({}));
vi.mock('../../main/platform', () => ({}));
vi.mock('../../main/power', () => ({}));
vi.mock('../../main/processExit', () => ({}));
vi.mock('../../main/state/syncMilestones', () => ({}));
vi.mock('../../main/systemInfo', () => ({}));
vi.mock('../../main/tray', () => ({}));
vi.mock('../../main/updater', () => ({}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test.each(['linux', 'win32', 'darwin'] as const)(
  'closing the last production window keeps the tray and nodes running on %s',
  async (platform) => {
    vi.stubEnv('NODE_ENV', 'production');
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      await import('../../main/main');
      app.emit('window-all-closed');
      expect(applicationLifecycle.requestQuit).not.toHaveBeenCalled();
    } finally {
      if (descriptor) Object.defineProperty(process, 'platform', descriptor);
    }
  },
);
