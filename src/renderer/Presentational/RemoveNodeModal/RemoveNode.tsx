import { useTranslation } from 'react-i18next';
import { Checkbox } from '../../Generics/redesign/Checkbox/Checkbox';
import { container, removeText, storagePathList } from './removeNode.css';

export interface RemoveNodeProps {
  nodeStorageUsedGBs?: number;
  storagePaths?: string[];
  keepData: boolean;
  isRemoving: boolean;
  errorMessage?: string;
  onKeepDataChange: (keepData: boolean) => void;
}

const RemoveNode = ({
  nodeStorageUsedGBs,
  storagePaths,
  keepData,
  isRemoving,
  errorMessage,
  onKeepDataChange,
}: RemoveNodeProps) => {
  const { t } = useTranslation();
  const storageSize = nodeStorageUsedGBs
    ? `(${nodeStorageUsedGBs.toFixed(1)}GB)`
    : t('CalculatingDataSize');

  return (
    <div className={container}>
      <p className={removeText}>{t('NodeSettingsWillBeRemoved')}</p>
      {storagePaths ? (
        <p className={removeText}>{t('OptionallyKeepData')}</p>
      ) : (
        <p className={removeText}>{t('UnverifiedNodeStorageWillBeKept')}</p>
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
