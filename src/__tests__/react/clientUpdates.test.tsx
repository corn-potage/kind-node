// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { NodeOverviewProps } from '../../renderer/Generics/redesign/consts';
import UpdateWrapper from '../../renderer/Presentational/UpdateModal/UpdateWrapper';
const check = vi.hoisted(() => vi.fn());
vi.mock('../../renderer/electronGlobal', () => ({
  default: { getCheckForControllerUpdate: check },
}));
vi.mock('../../renderer/Presentational/UpdateModal/Update', () => ({
  default: ({ updateStatus }: { updateStatus: string }) => (
    <p>{updateStatus}</p>
  ),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
test.each(['update', 'check'])(
  '%s refreshes offers and handles offline checks',
  async (deeplink) => {
    check.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
    const open = () =>
      render(
        <UpdateWrapper
          deeplink={deeplink}
          modalOnClose={vi.fn()}
          nodeOverview={{ nodeId: 'client' } as NodeOverviewProps}
        />,
      );
    const modal = open();
    await screen.findByText('checkFailed');
    modal.unmount();
    open();
    await screen.findByText('updateAvailable');
    expect(check).toHaveBeenCalledTimes(2);
  },
);
import { act } from '@testing-library/react';
import ControllerUpdate from '../../renderer/Presentational/ControllerUpdate/ControllerUpdate';
const selected = vi.hoisted(() => vi.fn());
vi.mock('../../renderer/state/hooks', () => ({ useAppSelector: selected }));
vi.mock('../../renderer/state/node', () => ({ selectSelectedNode: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
test('only a node switch refreshes discovery and late results are ignored', async () => {
  let resolveFirst: (value: unknown) => void = () => {};
  let rejectLast: (error: Error) => void = () => {};
  check
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    )
    .mockResolvedValueOnce({ version: '1' })
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectLast = reject;
      }),
    );
  selected.mockReturnValue({ id: 'a', spec: { version: '1' } });
  const view = render(<ControllerUpdate />);
  selected.mockReturnValue({
    id: 'a',
    spec: { version: '1' },
    updateAvailable: true,
  });
  view.rerender(<ControllerUpdate />);
  expect(check).toHaveBeenCalledOnce();
  selected.mockReturnValue({ id: 'b', spec: { version: '1' } });
  view.rerender(<ControllerUpdate />);
  await screen.findByText('ClientImageChanged');
  await act(async () => resolveFirst({ version: '0' }));
  expect(screen.getByText('ClientImageChanged')).toBeTruthy();
  selected.mockReturnValue({ id: 'c', spec: { version: '1' } });
  view.rerender(<ControllerUpdate />);
  expect(screen.queryByText('ClientImageChanged')).toBeNull();
  view.unmount();
  await act(async () => rejectLast(new Error('offline')));
  expect(check).toHaveBeenCalledTimes(3);
});
