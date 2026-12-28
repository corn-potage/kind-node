import { useTranslation } from 'react-i18next';
import { totalDiskUsage } from '../../../common/health';
import { Checkbox } from '../../Generics/redesign/Checkbox/Checkbox';
import { container, removeText, storagePathList } from './removeNode.css';

export interface RemoveNodeProps {
  clients?: { id: string; name: string; size?: number }[];
  nodeStorageUsedGBs?: number;
  storagePaths?: string[];
  keepData: boolean;
  isRemoving: boolean;
  errorMessage?: string;
  onKeepDataChange: (keepData: boolean) => void;
}

const RemoveNode = ({
  clients,
  nodeStorageUsedGBs,
  storagePaths,
  keepData,
  isRemoving,
  errorMessage,
  onKeepDataChange,
}: RemoveNodeProps) => {
  const { t } = useTranslation();
  const formatSize = (size?: number) =>
    size === undefined ? t('SizeUnavailable') : `${size.toFixed(1)} GB`;
  const total = clients
    ? totalDiskUsage(clients.map((client) => client.size))
    : nodeStorageUsedGBs;
  const storageSize = `(${formatSize(total)})`;

  return (
    <div className={container}>
      <p className={removeText}>{t('NodeSettingsWillBeRemoved')}</p>
      {storagePaths ? (
        <p className={removeText}>{t('OptionallyKeepData')}</p>
      ) : (
        <p className={removeText}>{t('UnverifiedNodeStorageWillBeKept')}</p>
      )}
      {storagePaths && clients && (
        <ul className={storagePathList}>
          {clients.map((client) => (
            <li key={client.id}>
              {client.name} · {formatSize(client.size)}
            </li>
          ))}
        </ul>
      )}
      <Checkbox
        label={t('KeepNodeData', { data: storagePaths ? storageSize : '' })}
        checked={keepData}
        disabled={isRemoving || !storagePaths}
        onClick={onKeepDataChange}
      />
      {storagePaths && !keepData && (
        <div>
          <p className={removeText}>{t('NodeStoragePathsToDelete')}</p>
          <ul className={storagePathList}>
            {storagePaths.map((storagePath) => (
              <li key={storagePath}>{storagePath}</li>
            ))}
          </ul>
        </div>
      )}
      {errorMessage && (
        <div role="alert" className={removeText}>
          <p>{t('RemoveNodeFailed')}</p>
          <p>{errorMessage}</p>
        </div>
      )}
    </div>
  );
};

export default RemoveNode;
