import React from 'react';
import { useTranslation } from 'react-i18next';
import type { MetricData } from '../../../../common/node';
import type { NodeBackgroundId } from '../../../assets/images/nodeBackgrounds';
import { Chart } from '../Chart/Chart';
import DiskCapacityBarChart from '../DiskCapacityBarChart/DiskCapacityBarChart';
import { HorizontalLine } from '../HorizontalLine/HorizontalLine';
import LabelValues from '../LabelValues/LabelValues';
import { container, contentHeader, contentTitle } from './tabContent.css';
import {
  getBreakdown,
  processMinMaxAverage,
  roundAndFormatPercentage,
} from './utils';

type DiskDataType = {
  diskFree: number;
  diskTotal: number;
};
export interface TabContentProps {
  tabId: string;
  metricData?: MetricData[];
  diskData?: DiskDataType;
  name: NodeBackgroundId;
}

export interface PeriodBreakdownDataProps {
  sync: {
    maximumBlocksBehind: string;
    minimumBlockTime: string;
    maximumBlockTime: string;
    averageBlockTime: string;
    totalDownTime: string;
  };
  cpu: {
    minimumUsage: string;
    maxUsage: string;
    averageUsage: string;
  };
  memory: {
    minimumUsage: string;
    maxUsage: string;
    averageUsage: string;
  };
  network: {
    dataReceived: string;
    dataSent: string;
    highestPeerCount: string;
    lowestPeerCount: string;
    averagePeerCount: string;
    highestDownloadSpeed: string;
    lowestDownloadSpeed: string;
    averageDownloadSpeed: string;
    highestUploadSpeed: string;
    lowestUploadSpeed: string;
    averageUploadSpeed: string;
  };
  disk: {
    dataWritten: string;
    dataRead: string;
    highestWriteSpeed: string;
    lowestWriteSpeed: string;
    averageWriteSpeed: string;
    highestReadSpeed: string;
    lowestReadSpeed: string;
    averageReadSpeed: string;
  };
}

type SectionLabelProps = {
  [key: string]: string;
};

const TabContent = ({ tabId, metricData, name, diskData }: TabContentProps) => {
  // switch statement here to determine which charts and sections to show?
  const { t: g } = useTranslation('genericComponents');
  const contentLabels: SectionLabelProps = {
    Sync: g('Synchronization'),
    CPU: g('CPUUsage'),
    Memory: g('MemoryUsage'),
    Network: g('NetworkUsage'),
    Disk: g('DiskUsage'),
  };

  const processPeriodBreakdownData = () => {
    if (tabId === 'CPU' || tabId === 'Memory') {
      const results = processMinMaxAverage(metricData);
      return {
        [tabId.toLowerCase()]: {
          minimumUsage: roundAndFormatPercentage(results.lowest),
          maxUsage: roundAndFormatPercentage(results.highest),
          averageUsage: roundAndFormatPercentage(results.average),
        },
      };
    }
    return {};
  };

  const renderDiskCapacity = () => {
    if (tabId === 'Disk') {
      const clientSpace = metricData?.[0]?.y;
      const { diskFree, diskTotal } = diskData ?? {};
      return (
        <>
          <div className={contentHeader}>
            <div className={contentTitle}>{g('Capacity')}</div>
          </div>
          <DiskCapacityBarChart
            freeSpace={diskFree}
            clientSpace={clientSpace}
            totalSpace={diskTotal}
            name={name}
          />
          <HorizontalLine type="content" />
        </>
      );
    }
    return null;
  };

  const breakdownData: { title: string; items: any[] } = {
    title: g('PeriodBreakdown'),
    items: getBreakdown(tabId.toLowerCase(), processPeriodBreakdownData()),
  };

  return (
    <div className={container}>
      {renderDiskCapacity()}
      <div className={contentHeader}>
        <div className={contentTitle}>{contentLabels[tabId]}</div>
        {/* <div className={contentPeriod}>Dropdown</div> */}
      </div>
      <Chart metricData={metricData} tabId={tabId} />
      <HorizontalLine type="content" />
      {tabId !== 'Disk' && (
        <div className="breakdown">
          <LabelValues {...breakdownData} />
        </div>
      )}
    </div>
  );
};

export default React.memo(TabContent);
