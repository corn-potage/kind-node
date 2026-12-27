// @vitest-environment happy-dom
import '@vanilla-extract/css/disableRuntimeStyles';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { RemoveNodeModal } from '../../renderer/Presentational/ModalManager/RemoveNodeModal';

const remove = vi.hoisted(() => vi.fn());
vi.mock('../../renderer/electronGlobal', () => ({
  default: { removeNodePackage: remove },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../renderer/Generics/redesign/Modal/Modal', () => ({
  Modal: ({
    children,
    modalOnSaveConfig,
  }: { children: ReactNode; modalOnSaveConfig: () => void }) => (
    <div>
      {children}
      <button type="button" onClick={modalOnSaveConfig}>
        Remove
      </button>
    </div>
  ),
}));
const service = { dataDir: '/service', storageOwnership: true };
const nodePackage = {
  id: 'package',
  runtime: { dataDir: '/package', storageOwnership: true },
  services: [{ node: { id: 'client' }, serviceName: 'Besu' }],
};
vi.mock('../../renderer/state/node', () => ({
  selectSelectedNodePackage: () => nodePackage,
  selectUserNodes: () => ({ nodes: { client: { runtime: service } } }),
}));
vi.mock('../../renderer/state/hooks', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({ runtime: { resources: {} } }),
}));

afterEach(() => {
  cleanup();
  remove.mockReset();
  service.storageOwnership = true;
});

it('confirms the displayed paths and permits retry after a failed stop', async () => {
  const close = vi.fn();
  remove.mockRejectedValueOnce(new Error('Stop failed'));
  render(<RemoveNodeModal modalOnClose={close} />);
  expect(
    screen.getAllByRole('listitem').map((item) => item.textContent),
  ).toEqual(['Besu · SizeUnavailable', '/package', '/service']);
  fireEvent.click(screen.getByText('Remove'));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Stop failed',
  );
  expect(close).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledWith('package', {
    isDeleteStorage: true,
    expectedStoragePaths: ['/package', '/service'],
  });
  fireEvent.click(screen.getByText('Remove'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it('keeps all storage when any service is unmarked', async () => {
  service.storageOwnership = false;
  const close = vi.fn();
  render(<RemoveNodeModal modalOnClose={close} />);
  expect(screen.queryByRole('list')).toBeNull();
  fireEvent.click(screen.getByText('Remove'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(remove).toHaveBeenCalledWith('package', { isDeleteStorage: false });
});
