import { configureStore } from '@reduxjs/toolkit';
import { render as rtlRender } from '@testing-library/react';
// test-utils.jsx
import type React from 'react';
import { Provider } from 'react-redux';
import modalReducer from '../../renderer/state/modal';
// import appStore from '../renderer/state/store';
import nodeReducer from '../../renderer/state/node';
import { RtkqNodeService } from '../../renderer/state/nodeService';
import { RtkqNotificationsService } from '../../renderer/state/notificationsService';
import runtimeReducer from '../../renderer/state/runtime';
// Import your own reducer
import { RtkqSettingsService } from '../../renderer/state/settingsService';

function render(
  ui: React.ReactElement,
  {
    store = configureStore({
      reducer: {
        node: nodeReducer,
        runtime: runtimeReducer,
        modal: modalReducer,
        [RtkqNodeService.reducerPath]: RtkqNodeService.reducer,
        [RtkqSettingsService.reducerPath]: RtkqSettingsService.reducer,
        [RtkqNotificationsService.reducerPath]:
          RtkqNotificationsService.reducer,
      },
      middleware: (getDefaultMiddleware) =>
        getDefaultMiddleware({
          serializableCheck: false,
        })
          .concat(RtkqNodeService.middleware)
          .concat(RtkqSettingsService.middleware)
          .concat(RtkqNotificationsService.middleware),
    }),
    // store = configureStore({
    //   reducer: {
    //     node: nodeReducer,
    //     [RtkqNodeService.reducerPath]: RtkqNodeService.reducer,
    //   },
    //   middleware: (getDefaultMiddleware) =>
    //     getDefaultMiddleware({
    //       serializableCheck: false,
    //     })
    //       .concat(RtkqNodeService.middleware)
    // }),
    // store: appStore,
    ...renderOptions
  } = {},
) {
  function Wrapper({ children }: React.PropsWithChildren) {
    return <Provider store={store}>{children}</Provider>;
  }
  return rtlRender(ui, { wrapper: Wrapper, ...renderOptions });
}

// re-export everything
export * from '@testing-library/react';
// override render method
export { render };
