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
import { NodeSettingsModal } from '../../renderer/Presentational/ModalManager/NodeSettingsModal';
import type { ModalConfig } from '../../renderer/Presentational/ModalManager/modalUtils';

const updateNode = vi.hoisted(() => vi.fn());
vi.mock('../../renderer/electronGlobal', () => ({
  default: { updateNode },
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
        Save
      </button>
    </div>
  ),
}));
vi.mock(
  '../../renderer/Presentational/NodeSettings/NodeSettingsWrapper',
  () => ({
    default: ({
      modalOnChangeConfig,
    }: { modalOnChangeConfig: (config: ModalConfig) => void }) => (
      <button
        type="button"
        onClick={() =>
          modalOnChangeConfig({
            selectedNode: { id: 'geth' } as ModalConfig['selectedNode'],
            settingsConfig: { configValuesMap: { httpPort: '8546' } },
          })
        }
      >
        Change
      </button>
    ),
  }),
);

afterEach(() => {
  cleanup();
  updateNode.mockReset();
});

it('stays open and shows the error when saving fails, then closes after a retry', async () => {
  const close = vi.fn();
  updateNode.mockRejectedValueOnce(
    new Error(
      "Error invoking remote method 'updateNode': Error: Stop the node before changing its settings.",
    ),
  );
  render(<NodeSettingsModal modalOnClose={close} />);
  fireEvent.click(screen.getByText('Change'));
  fireEvent.click(screen.getByText('Save'));

  expect(
    (await screen.findByRole('alert')).textContent?.includes(
      'Stop the node before changing its settings.',
    ),
  ).toBe(true);
  expect(close).not.toHaveBeenCalled();
  expect(updateNode).toHaveBeenCalledWith('geth', {
    config: { configValuesMap: { httpPort: '8546' } },
  });

  updateNode.mockResolvedValueOnce({});
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
});
