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
