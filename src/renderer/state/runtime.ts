import { type PayloadAction, createSlice } from '@reduxjs/toolkit';
import {
  type RuntimeChange,
  type RuntimeState,
  applyRuntimeChange,
  emptyRuntime,
} from '../../common/health';

const runtime = createSlice({
  name: 'runtime',
  initialState: emptyRuntime(),
  reducers: {
    initializeRuntime: (_, action: PayloadAction<RuntimeState>) =>
      action.payload,
    updateRuntime: (state, action: PayloadAction<RuntimeChange>) =>
      applyRuntimeChange(state, action.payload),
  },
});
export const { initializeRuntime, updateRuntime } = runtime.actions;
export default runtime.reducer;
