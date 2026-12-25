import { defineConfig } from 'vite';

// Electron Forge's Vite plugin supplies the entry, output, externals and defines.
// https://www.electronforge.io/config/plugins/vite
export default defineConfig({
  build: {
    sourcemap: true,
  },
});
