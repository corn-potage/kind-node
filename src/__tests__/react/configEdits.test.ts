import { expect, test } from 'vitest';
import {
  mergeObjectReducer,
  mergeObjectReducerWithReset,
} from '../../renderer/Presentational/AddNodeConfiguration/deepMerge';
test('a multi-select edit can remove the last item without overwriting other settings', () => {
  const before = { client: { apis: ['eth', 'net'], network: 'Hoodi' } };
  const after = mergeObjectReducer(before, { client: { apis: ['eth'] } });
  expect(after.client.apis).toEqual(['eth']);
  const payload: object = { client: { apis: [] } };
  expect(
    mergeObjectReducerWithReset(after, {
      payload,
    }),
  ).toEqual({ client: { apis: [], network: 'Hoodi' } });
  expect(before.client.apis).toEqual(['eth', 'net']);
});
