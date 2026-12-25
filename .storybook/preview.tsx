import React from 'react';

// Must load before any app code reads window.electron.
import './electronMock';

import RedesignContainer from '../src/renderer/Generics/redesign/RedesignContainer';
import type { Preview } from '@storybook/react-vite';

export const parameters = {
  // actions: { argTypesRegex: '^on[A-Z].*' },
  controls: {
    matchers: {
      // color: /(background|color)$/i,
      date: /Date$/,
    },
  },
};
const preview: Preview = {
  parameters,
  decorators: [
    (Story) => (
      <RedesignContainer>
        <Story />
      </RedesignContainer>
    ),
  ],
};

export default preview;
