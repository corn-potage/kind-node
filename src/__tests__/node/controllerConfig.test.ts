import { expect, test } from 'vitest';
import { calcNewControllerConfig } from '../../common/node-spec-tool/updateActiveControllerConfig';
import type { NodeSpecification } from '../../common/nodeSpec';
test('spec migration retains supported API selections by value', () => {
  const spec = {
    configTranslation: {
      apis: {
        uiControl: {
          type: 'select/multiple',
          controlTranslations: [{ value: 'eth' }, { value: 'net' }],
        },
      },
    },
  } as unknown as NodeSpecification;
  expect(
    calcNewControllerConfig(spec, { apis: ['net', 'removed', 'eth'] }),
  ).toEqual({ apis: ['net', 'eth'] });
});
