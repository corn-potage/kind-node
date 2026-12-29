import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { injectDefaultControllerConfig } from '../../../common/node-spec-tool/injectDefaultControllerConfig.js';
import {
  type UserSpecDiff,
  calcUserSpecDiff,
} from '../../../common/node-spec-tool/specDiff.js';

import type { NodeSpecification } from '../../../common/nodeSpec.js';

import electron from '../../electronGlobal.js';
import { useAppSelector } from '../../state/hooks.js';
import { selectSelectedNode } from '../../state/node.js';
import {
  container,
  contentContainer,
  contentSection,
  contentTitle,
} from './controllerUpdate.css.js';

const ControllerUpdate = () => {
  const { t } = useTranslation();
  const selectedNode = useAppSelector(selectSelectedNode);
  const [sLatestController, setLatestController] = useState<
    NodeSpecification | undefined
  >();
  const [sChangeMessage, setChangeMessage] = useState<string>();
  const [sUserSpecDiffs, setUserSpecDiffs] = useState<
    UserSpecDiff[] | undefined
  >();

  const nodeId = selectedNode?.id;
  const [checkFailed, setCheckFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setLatestController(undefined);
    setChangeMessage(undefined);
    setUserSpecDiffs(undefined);
    setCheckFailed(false);
    if (nodeId) {
      void electron.getCheckForControllerUpdate(nodeId).then(
        (latest) => {
          if (active) setLatestController(latest);
        },
        () => {
          if (active) setCheckFailed(true);
        },
      );
    }
    return () => {
      active = false;
    };
  }, [nodeId]);

  useEffect(() => {
    let newSpecDiffs;
    if (selectedNode?.spec && sLatestController) {
      if (selectedNode.spec.version === sLatestController.version) {
        setChangeMessage(t('ClientImageChanged'));
        return;
      }
      // This should always be run before calcUserSpecDiff
      //  otherwise default config not included in the newSpec will show as removed
      injectDefaultControllerConfig(sLatestController);
      newSpecDiffs = calcUserSpecDiff(selectedNode?.spec, sLatestController);
    }
    setUserSpecDiffs(newSpecDiffs);
  }, [sLatestController]);

  return (
    <div className={container}>
      <div className={contentContainer}>
        <div className={contentSection}>
          {sUserSpecDiffs?.map((diff: UserSpecDiff, index: number) => {
            // biome-ignore lint/suspicious/noArrayIndexKey: <explanation>
            return <div key={index}>{diff.message}</div>;
          })}
          <p>{checkFailed ? t('ClientCheckFailed') : sChangeMessage}</p>
        </div>
      </div>
    </div>
  );
};

export default ControllerUpdate;
