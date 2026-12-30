// @vitest-environment happy-dom
import '@vanilla-extract/css/disableRuntimeStyles';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyRuntime } from '../../common/health';
import { NodeStatus } from '../../common/node';
import { ClientCard } from '../../renderer/Generics/redesign/ClientCard/ClientCard';
import { Header } from '../../renderer/Generics/redesign/Header/Header';
import { MetricTypes } from '../../renderer/Generics/redesign/MetricTypes/MetricTypes';
import type { NodeOverviewProps } from '../../renderer/Generics/redesign/consts';
import {
  getStatusObject,
  getSyncStatus,
} from '../../renderer/Generics/redesign/utils';
import Update from '../../renderer/Presentational/UpdateModal/Update';
import type { RootState } from '../../renderer/state/store';
import { selectSyncMilestone } from '../../renderer/state/syncHistory';

vi.mock('../../renderer/state/hooks', () => ({
  useAppDispatch: () => vi.fn(),
}));
vi.mock('../../renderer/electronGlobal', () => ({ default: {} }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

describe('shared health', () => {
  it('requires an explicit synced observation while running', () => {
    expect(getSyncStatus(getStatusObject(NodeStatus.running))).toBe(
      'connecting',
    );
    expect(getSyncStatus(getStatusObject(NodeStatus.running, 'unknown'))).toBe(
      'unknown',
    );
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
      status: getStatusObject(
        NodeStatus.running,
        'degraded',
        false,
        'syncing',
        'initial',
      ),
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
    renderCard(NodeStatus.running, {
      status: getStatusObject(NodeStatus.running),
    });
    expect(screen.queryByText('InitialSyncInProgress')).toBeNull();
    expect(screen.getByText('health.connecting')).toBeTruthy();
  });
});

it('spins during startup, connecting and sync, then shows a dot for online or degraded', () => {
  const metric = (statsValue: string) => (
    <MetricTypes statsType="status" statsValue={statsValue} />
  );
  const { container, rerender } = render(metric('starting'));
  for (const phase of ['starting', 'connecting', 'initializing', 'updating']) {
    rerender(metric(phase));
    expect(container.querySelectorAll('svg')).toHaveLength(1);
  }
  for (const phase of ['synchronized', 'degraded', 'unavailable']) {
    rerender(metric(phase));
    expect(container.querySelector('svg')).toBeNull();
  }
  expect(screen.getByText('CheckPodman')).toBeTruthy();
});

it('shows observed sync alongside a real degraded warning', () => {
  render(
    <MetricTypes
      statsType="status"
      statsValue="degraded"
      syncStatus="syncing"
    />,
  );
  expect(screen.getByText('health.syncing')).toBeTruthy();
  expect(screen.getByText('health.degraded')).toBeTruthy();
});

it('distinguishes an unavailable container from an unknown RPC reading', () => {
  expect(getSyncStatus(getStatusObject(NodeStatus.unknown))).toBe(
    'unavailable',
  );
  renderCard(NodeStatus.unknown);
  expect(screen.getByText('RuntimeUnavailable')).toBeTruthy();
});

it('treats returning clients as catching up and keeps other packages independent', () => {
  const state = {
    runtime: {
      ...emptyRuntime(),
      sync: { 'one:Mainnet': 'synced', 'two:Mainnet': 'initial' },
    },
  } as unknown as RootState;
  const status = getStatusObject(
    NodeStatus.running,
    'syncing',
    false,
    'syncing',
    selectSyncMilestone(state, 'one', 'Mainnet'),
  );
  expect(getSyncStatus(status)).toBe('catchingUp');
  expect(selectSyncMilestone(state, 'two', 'Mainnet')).toBe('initial');
  expect(selectSyncMilestone(state, 'one', 'Sepolia')).toBeNull();
  const { container } = renderCard(NodeStatus.running, {
    status,
    stats: { currentBlock: 999, highestBlock: 1001 },
  });
  expect(screen.getByText('CatchingUp')).toBeTruthy();
  expect(
    container.querySelector<HTMLElement>('[style*="background-image"]')?.style
      .height,
  ).toBe('166px');
});

it.each([false, true])(
  'reserves space only for visible badges (update available %s)',
  (update) => {
    const { container } = renderCard(NodeStatus.running, {
      status: getStatusObject(NodeStatus.running, 'syncing', update, 'syncing'),
      stats: { currentBlock: 10, highestBlock: 20 },
    });
    expect(screen.getByText('Syncing')).toBeTruthy();
    expect(
      container.querySelector<HTMLElement>('[style*="background-image"]')?.style
        .height,
    ).toBe(update ? '132px' : '166px');
  },
);

it('shows installation progress and keeps the dashboard locked after closing', () => {
  const overview: NodeOverviewProps = {
    nodeId: 'pair',
    name: 'nimbus',
    title: 'Ethereum',
    info: 'Mainnet',
    screenType: 'nodePackage',
    rpcTranslation: 'eth-l1',
    status: getStatusObject(NodeStatus.updating, 'unknown', true),
    stats: {},
  };
  const { container, rerender } = render(
    <Update
      isUpdating
      updateStatus="installing"
      onUpdate={vi.fn()}
      modalOnClose={vi.fn()}
      nodeOverview={overview}
    />,
  );
  expect(screen.getByText('ClientUpdating')).toBeTruthy();
  expect(container.querySelector('svg')).toBeTruthy();
  rerender(
    <MemoryRouter>
      <Header nodeOverview={overview} isPodmanRunning />
    </MemoryRouter>,
  );
  expect(screen.getByText('Stop').closest('button')?.disabled).toBe(true);
  expect(
    container.querySelector<HTMLButtonElement>('#nodeSettingsBtn')?.disabled,
  ).toBe(true);
  expect(screen.queryByText('UpdateAvailable')).toBeNull();
});
