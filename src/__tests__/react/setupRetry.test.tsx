// @vitest-environment happy-dom
import '@vanilla-extract/css/disableRuntimeStyles';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AddNodeStepper from '../../renderer/Presentational/AddNodeStepper/AddNodeStepper';
import { AddNodeModal } from '../../renderer/Presentational/ModalManager/AddNodeModal';

const bridge = vi.hoisted(() => ({
  getNodeLibrary: async () => ({
    besu: { specId: 'besu', displayName: 'Besu', systemRequirements: {} },
  }),
  getNodePackageLibrary: async () => ({
    ethereum: {
      specId: 'ethereum',
      displayName: 'Ethereum',
      systemRequirements: {},
      execution: {
        services: [
          {
            serviceId: 'executionClient',
            name: 'Execution',
            nodeOptions: ['besu'],
          },
        ],
      },
    },
  }),
  getNodesDefaultStorageLocation: vi.fn(async () => ({
    folderPath: '/home',
    freeStorageGBs: 765,
  })),
  openDialogForStorageLocation: async () => ({
    folderPath: '/external',
    freeStorageGBs: 0,
  }),
  addNodePackage: vi.fn(),
  startNodePackage: vi.fn(async () => true),
}));
vi.mock('../../renderer/electronGlobal', () => ({ default: bridge }));
vi.mock('../../renderer/ThemeManager', () => ({
  useTheme: () => ({ isDarkTheme: false }),
}));
vi.mock('../../renderer/state/hooks', () => ({
  useAppDispatch: () => vi.fn(),
}));
vi.mock('../../renderer/state/settingsService', () => ({
  useGetPodmanDetailsQuery: () => ({ data: { isRunning: true } }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: { space?: number }) =>
      args?.space === undefined ? key : `${args.space} GB`,
  }),
}));
vi.mock('../../renderer/Presentational/AddNode/AddNode', () => ({
  default: ({
    onChange,
    setNode,
    nodePackageLibrary,
  }: {
    nodePackageLibrary?: Awaited<
      ReturnType<typeof bridge.getNodePackageLibrary>
    >;
    onChange?: (selection: object) => void;
    setNode?: (node: object, selection: object) => void;
  }) => (
    <button
      type="button"
      disabled={!nodePackageLibrary}
      onClick={() => {
        const node = nodePackageLibrary.ethereum;
        onChange?.({ node });
        setNode?.(node, { node });
      }}
    >
      Choose
    </button>
  ),
}));
vi.mock(
  '../../renderer/Presentational/NodeRequirements/NodeRequirements',
  () => ({ default: () => <div>Requirements</div> }),
);
vi.mock(
  '../../renderer/Presentational/PodmanInstallation/PodmanInstallation',
  () => ({
    default: ({ onChange }: { onChange: (value: string) => void }) => (
      <button type="button" onClick={() => onChange('done')}>
        Ready
      </button>
    ),
  }),
);
vi.mock('../../renderer/Generics/redesign/SpecialSelect/SpecialSelect', () => ({
  default: ({ selectedOption }: { selectedOption?: { label: string } }) => (
    <div>{selectedOption?.label}</div>
  ),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each([true, false])(
  'restores the chosen drive and retries creation once (modal %s)',
  async (modal) => {
    const done = vi.fn();
    const pending = Promise.withResolvers<never>();
    bridge.addNodePackage
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ node: { id: 'created' } });
    render(
      modal ? (
        <AddNodeModal modalOnClose={done} />
      ) : (
        <AddNodeStepper onChange={done} />
      ),
    );
    const click = (label: string) => fireEvent.click(screen.getByText(label));
    const next = () => click(modal ? 'Continue' : 'NextStep');
    const previous = modal ? 'Back' : 'Previous';
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Choose' }).hasAttribute('disabled'),
      ).toBe(false),
    );
    click('Choose');
    next();
    await screen.findByText('765 GB');
    click('Change');
    await screen.findByText('0 GB');
    next();
    click(previous);
    await screen.findByText('0 GB');
    expect(screen.getByPlaceholderText('/external')).toBeTruthy();
    expect(bridge.getNodesDefaultStorageLocation).toHaveBeenCalledOnce();
    next();
    if (!modal) {
      next();
      click('Ready');
    }
    const submit = modal ? 'StartNode' : 'NextStep';
    click(submit);
    click(submit);
    expect(bridge.addNodePackage).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    pending.reject(new Error('unwritable directory'));
    await screen.findByRole('alert');
    expect(done).not.toHaveBeenCalled();
    expect(bridge.startNodePackage).not.toHaveBeenCalled();
    click(submit);
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(bridge.addNodePackage.mock.calls[1]).toEqual(
      bridge.addNodePackage.mock.calls[0],
    );
    expect(bridge.addNodePackage.mock.calls[1][2].storageLocation).toBe(
      '/external',
    );
    expect(bridge.addNodePackage.mock.calls[1][1][0].spec.specId).toBe('besu');
    expect(bridge.startNodePackage).toHaveBeenCalledExactlyOnceWith('created');
  },
);
