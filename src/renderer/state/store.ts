import { configureStore } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query/react';
import modalReducer from './modal';
import nodeReducer from './node';
import { RtkqNodeService } from './nodeService';
import { RtkqNotificationsService } from './notificationsService';
import runtimeReducer from './runtime';
import { RtkqSettingsService } from './settingsService';

export const store = configureStore({
  reducer: {
    node: nodeReducer,
    runtime: runtimeReducer,
    modal: modalReducer,
    [RtkqNodeService.reducerPath]: RtkqNodeService.reducer,
    [RtkqSettingsService.reducerPath]: RtkqSettingsService.reducer,
    [RtkqNotificationsService.reducerPath]: RtkqNotificationsService.reducer,
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({
      serializableCheck: false,
    })
      .concat(RtkqNodeService.middleware)
      .concat(RtkqSettingsService.middleware)
      .concat(RtkqNotificationsService.middleware),
});
// optional, but required for refetchOnFocus/refetchOnReconnect behaviors
setupListeners(store.dispatch);

export default store;

// Infer the `RootState` and `AppDispatch` types from the store itself
export type RootState = ReturnType<typeof store.getState>;
// Inferred type: {posts: PostsState, comments: CommentsState, users: UsersState}
export type AppDispatch = typeof store.dispatch;
