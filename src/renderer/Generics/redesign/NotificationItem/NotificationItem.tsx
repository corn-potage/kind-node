import moment from 'moment';
import type { StoredNotification } from '../../../../common/system';
import { NotificationIcon } from '../NotificationIcon/NotificationIcon';
import {
  container,
  dateStyle,
  iconContainer,
  infoStyle,
  rowContainer,
  textContainer,
  titleStyle,
} from './notificationItem.css';

export type { NotificationStatus } from '../../../../common/system';

export interface NotificationItemProps extends StoredNotification {
  /**
   * Optional click handler
   */
  onClick?: () => void;
}

export const NotificationItem = ({
  onClick,
  title,
  description,
  status,
  unread,
  timestamp,
}: NotificationItemProps) => {
  const onClickAction = () => {
    if (onClick) {
      onClick();
    }
  };

  const containerStyles = [container];

  return (
    <div
      className={containerStyles.join(' ')}
      onClick={onClickAction}
      onKeyDown={onClickAction}
      // biome-ignore lint: useSemanticElements
      role="button"
      tabIndex={0}
    >
      <div className={iconContainer}>
        <NotificationIcon unread={unread} status={status} />
      </div>
      <div className={textContainer}>
        <div className={rowContainer}>
          <div className={titleStyle}>{title}</div>
          <div className={dateStyle}>
            {moment(timestamp).format('MMM Do h:mm a')}
          </div>
        </div>
        <div className={infoStyle}>{description}</div>
      </div>
    </div>
  );
};
