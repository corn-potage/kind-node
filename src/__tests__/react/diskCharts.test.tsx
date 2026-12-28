// @vitest-environment happy-dom
import '@vanilla-extract/css/disableRuntimeStyles';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TabContent from '../../renderer/Generics/redesign/TabContent/TabContent';

const setData = vi.hoisted(() => vi.fn());
vi.mock('highcharts-react-official', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    default: forwardRef(
      (
        {
          options,
        }: {
          options: {
            yAxis: { labels: { format: string } };
            tooltip: { formatter: (this: { y: number }) => string };
          };
        },
        ref,
      ) => {
        useImperativeHandle(ref, () => ({ chart: { series: [{ setData }] } }));
        return (
          <div>
            {options.yAxis.labels.format}{' '}
            {options.tooltip.formatter.call({ y: 1.5 })}
          </div>
        );
      },
    ),
  };
});
vi.mock('../../renderer/i18n', () => ({
  default: { t: (key: string) => key },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
afterEach(cleanup);

it('refreshes equal-length histories, splits disk capacity and scales TB consistently', () => {
  const display = (
    x: number,
    y: number,
    diskFree: number,
    diskTotal = 1000,
  ) => (
    <TabContent
      name="nimbus"
      tabId="Disk"
      metricData={[
        { x, y },
        { x: x - 1, y: 200 },
      ]}
      diskData={{ diskFree, diskTotal }}
    />
  );
  const { rerender } = render(display(2, 400, 300));
  expect(screen.getAllByText('300.00 GB')).toHaveLength(2);
  expect(screen.getByText('400.00 GB')).toBeTruthy();
  rerender(display(3, 500, 250));
  expect(screen.getAllByText('250.00 GB')).toHaveLength(2);
  expect(setData.mock.lastCall[0]).toEqual([
    { x: 2, y: 200 },
    { x: 3, y: 500 },
  ]);
  rerender(display(3, 500, 100));
  expect(screen.getByText('100.00 GB')).toBeTruthy();
  rerender(display(4, 1536, 200, 3000));
  expect(setData.mock.lastCall[0][1]).toEqual({ x: 4, y: 1.5 });
  expect(screen.getByText('{value} TB 1.50 TB')).toBeTruthy();
});
