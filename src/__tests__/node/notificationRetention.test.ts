import { expect, test, vi } from 'vitest';
import {
  NOTIFICATIONS_KEY,
  addNotification,
  getNotifications,
} from '../../main/state/notifications';
import store from '../../main/state/store';
vi.mock('electron', () => ({ Notification: vi.fn() }));
vi.mock('../../main/i18nMain', () => ({
  default: { t: (key: string) => key },
}));
vi.mock('../../main/messenger', () => ({ send: vi.fn(), CHANNELS: {} }));
vi.mock('../../main/state/settings', () => ({
  getSetIsNotificationsEnabled: () => false,
}));
vi.mock('../../main/state/store', async () =>
  (await import('../fixtures/memoryStore')).memoryStoreModule(),
);
test('a full notification history accepts new entries and evicts the oldest', () => {
  store.set(
    NOTIFICATIONS_KEY,
    Array.from({ length: 1000 }, (_, i) => ({ key: String(i) })),
  );
  addNotification({
    title: 'new',
    description: 'notice',
    status: 'info',
    limit: 0,
  });
  const history = getNotifications();
  expect(history).toHaveLength(1000);
  expect(history[0].key).toBe('new');
  expect(history.at(-1).key).toBe('998');
});
