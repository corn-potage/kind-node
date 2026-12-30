// @vitest-environment happy-dom
import '@vanilla-extract/css/disableRuntimeStyles';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import ethereumSpec from '../../common/NodeSpecs/ethereum/ethereum-v1.0.0.json';
import nethermindSpec from '../../common/NodeSpecs/nethermind/nethermind-v1.0.0.json';
import type Node from '../../common/node';
import type {
  NodeLibrary,
  NodePackageLibrary,
  NodePackageSpecification,
  NodeSpecification,
} from '../../common/nodeSpec';
import AddNodeConfiguration, {
  type AddNodeConfigurationValues,
} from '../../renderer/Presentational/AddNodeConfiguration/AddNodeConfiguration';
import type { ModalConfig } from '../../renderer/Presentational/ModalManager/modalUtils';
import NodeSettingsWrapper from '../../renderer/Presentational/NodeSettings/NodeSettingsWrapper';

const mockSelectedNode = vi.hoisted(() => ({
  current: undefined as Node | undefined,
}));

vi.mock('../../renderer/state/hooks', () => ({
  useAppDispatch: () => vi.fn(),
  useAppSelector: () => mockSelectedNode.current,
}));
vi.mock('../../renderer/state/node', () => ({
  selectSelectedNode: vi.fn(),
}));
vi.mock('../../renderer/state/modal', () => ({
  setModalState: vi.fn((payload: unknown) => ({ type: 'modal', payload })),
}));
vi.mock('../../renderer/electronGlobal', () => ({
  default: {
    getNodesDefaultStorageLocation: vi.fn().mockResolvedValue({
      folderPath: '/data',
      freeStorageGBs: 500,
    }),
    openDialogForStorageLocation: vi.fn(),
    getNodeStartCommand: vi.fn().mockResolvedValue('podman run nethermind'),
  },
}));
const t = (key: string) => key;
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t }),
}));
vi.mock('../../renderer/Generics/redesign/Icon/Icon', () => ({
  Icon: (): null => null,
}));
vi.mock('../../renderer/Presentational/NodeSettings/NodeSettings', () => ({
  default: ({
    onChange,
  }: {
    onChange: (key: string, value: string) => void;
  }): ReactElement => (
    <button type="button" onClick={() => onChange('httpPort', '8546')}>
      EditHttpPort
    </button>
  ),
}));
vi.mock('../../renderer/Generics/redesign/Select/Select', () => ({
  default: ({
    value,
    options,
    onChange,
  }: {
    value?: string;
    options: { value: string; label: string }[];
    onChange?: (option: { value: string; label: string }) => void;
  }) => (
    <select
      value={value ?? ''}
      onChange={(e) => {
        const option = options.find((o) => o.value === e.target.value);
        if (option) onChange?.(option);
      }}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  ),
}));

afterEach(() => {
  cleanup();
  mockSelectedNode.current = undefined;
});

it('displays Nethermind snap defaults in Advanced Options, allows overrides, and clears them when switching to archive', async () => {
  const pkgSpec: NodePackageSpecification = {
    ...(ethereumSpec as NodePackageSpecification),
    execution: {
      ...(ethereumSpec.execution as NodePackageSpecification['execution']),
      services: [
        {
          serviceId: 'executionClient',
          name: 'Execution Client',
          nodeOptions: ['nethermind'],
          required: true,
        },
      ],
    },
  };
  const nodeLibrary: NodeLibrary = {
    nethermind: nethermindSpec as NodeSpecification,
  };
  const nodePackageLibrary: NodePackageLibrary = {
    ethereum: pkgSpec,
  };

  let latest: AddNodeConfigurationValues = {};
  const setTemp = vi.fn();

  render(
    <AddNodeConfiguration
      nodeId="ethereum"
      nodeLibrary={nodeLibrary}
      nodePackageLibrary={nodePackageLibrary}
      storageDetails={{ folderPath: '/data', freeStorageGBs: 500 }}
      tempConfigValues={{}}
      setTemporaryClientConfigValues={setTemp}
      onChange={(val) => {
        latest = val;
      }}
    />,
  );

  fireEvent.click(await screen.findByText('ShowAdvancedOptions'));

  const getSelectFor = (label: string) => {
    const labelEl = screen.getByText(label);
    const row = labelEl.parentElement?.parentElement;
    const select = row?.querySelector('select');
    expect(select).not.toBeNull();
    return select as HTMLSelectElement;
  };

  await waitFor(() => {
    expect(getSelectFor('Flat DB state storage').value).toBe('Enabled');
    expect(getSelectFor('Flat DB historical state').value).toBe('Disabled');
    expect(getSelectFor('History pruning').value).toBe('Rolling');
  });

  // Override an advanced setting while on snap
  fireEvent.change(getSelectFor('History pruning'), {
    target: { value: 'Disabled' },
  });
  await waitFor(() => {
    expect(latest.clientConfigValues?.nethermind?.historyPruning).toBe(
      'Disabled',
    );
  });

  // Switching to archive updates the displayed controls to Default and clears overrides
  fireEvent.click(screen.getByText('archive'));
  await waitFor(() => {
    expect(getSelectFor('Flat DB state storage').value).toBe('Default');
    expect(getSelectFor('Flat DB historical state').value).toBe('Default');
    expect(getSelectFor('History pruning').value).toBe('Default');
    expect(
      latest.clientConfigValues?.nethermind?.historyPruning,
    ).toBeUndefined();
    expect(
      latest.clientConfigValues?.nethermind?.flatDbEnabled,
    ).toBeUndefined();
    expect(
      latest.clientConfigValues?.nethermind?.flatDbHistoryEnabled,
    ).toBeUndefined();
  });

  // Editing another advanced setting on archive must NOT re-emit the cleared snap override
  fireEvent.change(getSelectFor('History pruning'), {
    target: { value: 'UseAncientBarriers' },
  });
  await waitFor(() => {
    expect(latest.clientConfigValues?.nethermind?.historyPruning).toBe(
      'UseAncientBarriers',
    );
    expect(
      latest.clientConfigValues?.nethermind?.flatDbEnabled,
    ).toBeUndefined();
  });
});

it('does not backfill hidden FlatDb keys when editing an existing Nethermind node in NodeSettingsWrapper', async () => {
  mockSelectedNode.current = {
    id: 'nm-existing',
    spec: nethermindSpec as NodeSpecification,
    status: 'stopped',
    createdTimestampMs: 1,
    runtime: {
      dataDir: '/data/nethermind',
      initialized: true,
      usage: { diskGBs: [], memoryBytes: [], cpuPercent: [], syncedBlock: 0 },
    },
    config: {
      executionType: 'docker',
      configValuesMap: {
        dataDir: '/data/nethermind',
        network: 'Mainnet',
        syncMode: 'snap',
        httpPort: '8545',
      },
    },
  } as Node;

  const modalOnChangeConfig = vi.fn<(config: ModalConfig) => void>();
  render(
    <NodeSettingsWrapper
      modalOnChangeConfig={modalOnChangeConfig}
      disableSaveButton={vi.fn()}
    />,
  );

  fireEvent.click(await screen.findByText('EditHttpPort'));
  await waitFor(() => {
    expect(modalOnChangeConfig).toHaveBeenCalled();
  });

  for (const [call] of modalOnChangeConfig.mock.calls) {
    const map = call.settingsConfig?.configValuesMap ?? {};
    expect('flatDbEnabled' in map).toBe(false);
    expect('flatDbHistoryEnabled' in map).toBe(false);
  }
});
