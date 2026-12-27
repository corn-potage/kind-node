// @vitest-environment happy-dom
import '@vanilla-extract/css/disableRuntimeStyles';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeStatus } from '../../common/node';
import { ClientCard } from '../../renderer/Generics/redesign/ClientCard/ClientCard';
import {
  getIsNodePackageSyncing,
  getStatusObject,
} from '../../renderer/Generics/redesign/utils';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

describe('getIsNodePackageSyncing', () => {
  const unknown: {
    executionIsSyncing?: boolean;
    consensusIsSyncing?: boolean;
    ethereumPackageBehind: boolean;
  } = {
    executionIsSyncing: undefined,
    consensusIsSyncing: undefined,
    ethereumPackageBehind: true,
  };

  it('treats unanswered clients as syncing only while running', () => {
    expect(
      getIsNodePackageSyncing({ status: NodeStatus.running, ...unknown }),
    ).toBe(true);
  });

  it.each([
    NodeStatus.errorRunning,
    NodeStatus.errorStarting,
    NodeStatus.stopped,
    NodeStatus.starting,
  ])('is not syncing when the package is %s', (status) => {
    expect(getIsNodePackageSyncing({ status, ...unknown })).toBe(false);
  });
});

const renderCard = (status: NodeStatus) =>
  render(
    <ClientCard
      id="nethermind-1"
      packageName="ethereum"
      version=""
      resources={[]}
      name="nethermind"
      displayName="Nethermind"
      nodeType="Execution Client"
      iconUrl=""
      status={getStatusObject(status, {
        isSyncing: true,
      } as Parameters<typeof getStatusObject>[1])}
      stats={{ currentBlock: 0, highestBlock: 0 }}
    />,
  );

describe('ClientCard', () => {
  it('shows an error, not sync progress, for a client that died', () => {
    renderCard(NodeStatus.errorRunning);
    expect(screen.getByText('Error')).toBeTruthy();
    expect(screen.queryByText('InitialSyncInProgress')).toBeNull();
  });

  it('shows no sync progress before a running client reports any', () => {
    renderCard(NodeStatus.running);
    expect(screen.queryByText('InitialSyncInProgress')).toBeNull();
    expect(screen.getByText('Running')).toBeTruthy();
  });
});
