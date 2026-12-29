// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import LogsWrapper from '../../renderer/Presentational/LogsWrapper/LogsWrapper';
const channel = vi.hoisted(() => ({
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
}));
vi.mock('../../renderer/ipc', () => ({
  subscribeToChannel: channel.subscribe,
}));
vi.mock('../../renderer/state/hooks', () => ({
  useAppSelector: () => 'client',
}));
vi.mock('../../renderer/state/node', () => ({ selectSelectedNodeId: vi.fn() }));
vi.mock('../../renderer/electronGlobal', () => ({
  default: { sendNodeLogs: vi.fn(), stopSendingNodeLogs: vi.fn() },
}));
vi.mock('../../renderer/Presentational/Logs/Logs', () => ({
  Logs: ({ sLogs }: { sLogs: number[] }) => (
    <span>
      {sLogs.length} from {sLogs[0]} to {sLogs.at(-1)}
    </span>
  ),
}));
afterEach(cleanup);
test('overflow drops only the oldest line and closing unsubscribes', () => {
  channel.subscribe.mockReturnValue(channel.unsubscribe);
  const view = render(<LogsWrapper />);
  const send = channel.subscribe.mock.calls[0][1];
  act(() => {
    for (let i = 0; i <= 1000; i++) send(i);
  });
  expect(screen.getByText('1000 from 1 to 1000')).toBeTruthy();
  view.unmount();
  expect(channel.unsubscribe).toHaveBeenCalledOnce();
});
