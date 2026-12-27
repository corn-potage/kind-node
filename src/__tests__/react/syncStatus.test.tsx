// @vitest-environment happy-dom
import '@vanilla-extract/css/disableRuntimeStyles';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeStatus } from '../../common/node';
import { ClientCard } from '../../renderer/Generics/redesign/ClientCard/ClientCard';
import {
  getStatusObject,
  getSyncStatus,
} from '../../renderer/Generics/redesign/utils';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

describe('shared health', () => {
  it('requires an explicit synced observation while running', () => {
    expect(getSyncStatus(getStatusObject(NodeStatus.running))).toBe('unknown');
    expect(getSyncStatus(getStatusObject(NodeStatus.running, 'synced'))).toBe(
      'synchronized',
    );
    expect(getSyncStatus(getStatusObject(NodeStatus.stopped, 'synced'))).toBe(
      'stopped',
    );
    expect(
      getSyncStatus(getStatusObject(NodeStatus.errorRunning, 'synced')),
    ).toBe('error');
  });
});
const renderCard = (
  status: NodeStatus,
  overrides: Partial<React.ComponentProps<typeof ClientCard>> = {},
) =>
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
      status={getStatusObject(status, 'connecting')}
      stats={{ currentBlock: 0, highestBlock: 0 }}
      {...overrides}
    />,
  );

describe('ClientCard', () => {
  it('keeps the sync progress visible alongside a peer warning', () => {
    renderCard(NodeStatus.running, {
      status: getStatusObject(NodeStatus.running, 'degraded', false, 'syncing'),
      stats: { currentBlock: 18, highestBlock: 100 },
      issues: ['lowPeers'],
    });
    expect(screen.getByText('LowPeerCount')).toBeTruthy();
    expect(screen.getByText('InitialSyncInProgress')).toBeTruthy();
  });

  it('shows synchronized alongside a peer warning', () => {
    renderCard(NodeStatus.running, {
      status: getStatusObject(NodeStatus.running, 'degraded', false, 'synced'),
      issues: ['lowPeers'],
    });
    expect(screen.getByText('LowPeerCount')).toBeTruthy();
    expect(screen.getByText('Synchronized')).toBeTruthy();
  });
  it('shows an error, not sync progress, for a client that died', () => {
    renderCard(NodeStatus.errorRunning);
    expect(screen.getByText('Error')).toBeTruthy();
    expect(screen.queryByText('InitialSyncInProgress')).toBeNull();
  });

  it('shows no sync progress before a running client reports any', () => {
    renderCard(NodeStatus.running);
    expect(screen.queryByText('InitialSyncInProgress')).toBeNull();
    expect(screen.getByText('health.connecting')).toBeTruthy();
  });
});
