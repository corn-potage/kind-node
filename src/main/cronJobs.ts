import { CronJob } from 'cron';
import { getServiceNodeIds } from '../common/nodeSelectors';
import logger from './logger';
import { setLastRunningTime } from './node/setLastRunningTime';
import { updateLocalNodeAndPackageLibrary } from './nodeLibraryManager.js';
import { getNodePackages } from './state/nodePackages';

const CRON_ONCE_A_DAY = '0 0 * * *';
const CRON_EVERY_HOUR = '0 * * * *';
// const CRON_ONCE_A_DAY = '* * * * *'; // one minute for testing

const updateNodesLastRunningTimeFunc = async () => {
  await Promise.all(
    getNodePackages()
      .filter(Boolean)
      .flatMap((nodePackage) => [
        setLastRunningTime(nodePackage.id, 'node'),
        ...getServiceNodeIds(nodePackage).map((id) =>
          setLastRunningTime(id, 'nodeService'),
        ),
      ]),
  );
};

const hourlyNodesNodesLastRunningTimeJob = new CronJob(
  CRON_EVERY_HOUR,
  async () => {
    logger.info('Running cron hourlyNodesNodesLastRunningTimeJob...');
    await updateNodesLastRunningTimeFunc();
    logger.info('End cron hourlyNodesNodesLastRunningTimeJob.');
  },
);

// Run once everyday at midnight in the user's local timezone
const dailyNodeUpdateCheck = new CronJob(CRON_ONCE_A_DAY, async () => {
  logger.info('Running cron dailyNodeUpdateCheck...');
  await updateLocalNodeAndPackageLibrary();
  logger.info('End cron dailyNodeUpdateCheck.');
});

let initialRunningTimeUpdate: ReturnType<typeof setTimeout>;

export const onExit = () => {
  // Stop cron jobs on app exit
  clearTimeout(initialRunningTimeUpdate);
  hourlyNodesNodesLastRunningTimeJob.stop();
  dailyNodeUpdateCheck.stop();
};

export const initialize = () => {
  // Start the cron jobs and then run some for a first time now
  hourlyNodesNodesLastRunningTimeJob.start();
  dailyNodeUpdateCheck.start();
  // Wait 30 seconds for front end to load
  initialRunningTimeUpdate = setTimeout(() => {
    updateNodesLastRunningTimeFunc();
  }, 30000); // 30 seconds
};
