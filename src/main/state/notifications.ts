import { Notification } from 'electron';

import type { StoredNotification } from '../../common/system';
import type { NotificationProps } from '../consts/notifications';
import i18nMain from '../i18nMain';
import { CHANNELS, send } from '../messenger';
import { getSetIsNotificationsEnabled } from './settings';
import store from './store';

export const NOTIFICATIONS_KEY = 'notifications';

export interface NotificationPopupType {
  title: string;
  body: string;
  silent: boolean;
}

/**
 * Called on app launch.
 * Initializes internal data structures for readiness.
 */
const initialize = () => {
  const notifications = store.get(NOTIFICATIONS_KEY);
  if (!notifications) {
    store.set(NOTIFICATIONS_KEY, []);
  }

  // Notify the UI when values change
  store.onDidChange(NOTIFICATIONS_KEY, () => {
    send(CHANNELS.notifications);
  });
};
initialize();

export const getNotifications = (): StoredNotification[] =>
  (store.get(NOTIFICATIONS_KEY) as StoredNotification[] | undefined) ?? [];

export const displayNotification = (notification: StoredNotification) => {
  const { title, description } = notification;
  const electronNotification = {
    title,
    body: description,
    silent: false,
  } as NotificationPopupType;
  const renderNotification = new Notification(electronNotification);
  renderNotification.show();
};

const checkIfNotificationCanBeAdded = (
  storedNotifications: StoredNotification[],
  notificationObject: NotificationProps,
) => {
  if (storedNotifications.length === 0) return true;
  if (storedNotifications.length === 1000) return false;
  const currentTimestamp = Date.now();
  const existingNotificationIndex = storedNotifications.findIndex(
    (notification: StoredNotification) =>
      notification.key === notificationObject.title,
  );
  if (existingNotificationIndex === -1) return true;

  const existingNotification = storedNotifications[existingNotificationIndex];

  // can be added if the current timestamp is more than the existing notification timestamp + the limit
  return (
    currentTimestamp > existingNotification.timestamp + notificationObject.limit
  );
};

// TODO: add variable support for language string keys
export const addNotification = (
  notificationObject: NotificationProps,
  variable?: string,
) => {
  const notifications = getNotifications();

  const { title, description, status } = notificationObject;

  if (checkIfNotificationCanBeAdded(notifications, notificationObject)) {
    const translatedTitle = i18nMain.t(`notifications:${title}`);
    const translatedDescription = i18nMain.t(`notifications:${description}`, {
      variable,
    });

    const newNotification = {
      key: title,
      title: translatedTitle,
      description: translatedDescription,
      unread: true,
      status: status as StoredNotification['status'],
      timestamp: Date.now(),
    };
    notifications.unshift(newNotification);
    store.set(NOTIFICATIONS_KEY, notifications);
    if (getSetIsNotificationsEnabled()) {
      displayNotification(newNotification);
    }
  }
};

export const markAllAsRead = () => {
  store.set(
    NOTIFICATIONS_KEY,
    getNotifications().map((notification) => ({
      ...notification,
      unread: false,
    })),
  );
};

export const removeNotifications = () => {
  store.set(NOTIFICATIONS_KEY, []);
};
