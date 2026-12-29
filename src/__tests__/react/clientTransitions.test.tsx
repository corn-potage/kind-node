// @vitest-environment happy-dom
import '@vanilla-extract/css/disableRuntimeStyles';
import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import Content from '../../renderer/Presentational/ContentMultipleClients/ContentMultipleClients';
vi.mock('../../renderer/state/hooks', () => ({
  useAppDispatch: () => vi.fn(),
}));
vi.mock('../../renderer/state/node', () => ({ updateSelectedNodeId: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../renderer/Generics/redesign/ClientCard/ClientCard', () => ({
  ClientCard: () => <span>Nethermind</span>,
}));
vi.mock('../../renderer/Generics/redesign/Header/Header', () => ({
  Header: (): null => null,
}));
vi.mock('../../renderer/Generics/redesign/HeaderMetrics/HeaderMetrics', () => ({
  HeaderMetrics: (): null => null,
}));
afterEach(cleanup);
it('renders an empty package, loads its clients and returns to an empty state', () => {
  type Props = ComponentProps<typeof Content>;
  const view = (loaded: boolean) => (
    <MemoryRouter>
      <Content
        clients={(loaded ? [{ id: 'el' }] : []) as Props['clients']}
        nodeContent={{ nodeId: 'eth' } as Props['nodeContent']}
        isPodmanRunning
      />
    </MemoryRouter>
  );
  const result = render(view(false));
  result.rerender(view(true));
  expect(screen.getByText('Nethermind')).toBeTruthy();
  result.rerender(view(false));
  expect(screen.queryByText('Nethermind')).toBeNull();
});
