// @vitest-environment happy-dom

import '@vanilla-extract/css/disableRuntimeStyles';
import type { InitOptions, i18n } from 'i18next';
import type { ComponentType } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { render } from './text-utils';

import App from '../../renderer/App';

vi.mock('../../renderer/electronGlobal');
vi.mock('../../renderer/state/network', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../renderer/state/network')>()),
  useGetNetworkConnectedQuery: () => ({ data: { isConnected: true } }),
}));

// The provider starts network detection as soon as services.ts is imported.
vi.mock('../../renderer/ethers', () => ({
  ethers: {
    providers: {
      JsonRpcProvider: class {
        async getNetwork() {
          return { chainId: 1, name: 'homestead' };
        }
      },
    },
  },
}));

type MockedI18N = {
  t: (key: string) => string;
  changeLanguage: (language?: string) => Promise<MockedI18N['t']>;
  init: (options?: InitOptions) => Promise<MockedI18N['t']>;
  use: (plugin: Parameters<i18n['use']>[0]) => MockedI18N;
};

const echoTranslation = vi.hoisted(() => (key: string) => key);

vi.mock('../../renderer/i18n', () => {
  const i18nMock: MockedI18N = {
    t: echoTranslation,
    changeLanguage: vi.fn(async () => echoTranslation),
    init: vi.fn(async () => echoTranslation),
    use: vi.fn(() => i18nMock),
  };

  return { default: i18nMock };
});

// Also mock react-i18next hooks and methods
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: echoTranslation,
    i18n: {
      changeLanguage: vi.fn(async () => echoTranslation),
    },
  }),
  withTranslation:
    () =>
    <Props,>(Component: ComponentType<Props>) =>
      Component,
}));

// this is just a little hack to silence a warning that we'll get until we
// upgrade to 16.9. See also: https://github.com/facebook/react/pull/14853
const originalError = console.error;
beforeAll(() => {
  console.error = (...args) => {
    if (/Warning.*not wrapped in act/.test(args[0])) {
      return;
    }
    originalError.call(console, ...args);
  };
});

afterAll(() => {
  console.error = originalError;
});

describe('App', () => {
  it('should render', () => {
    expect(render(<App />)).toBeTruthy();
  });
});
