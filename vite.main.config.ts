import { defineConfig } from 'vite';

// Electron Forge's Vite plugin supplies the entry, output, externals and defines.
// Dependencies are bundled, because Forge doesn't copy node_modules into the app.
// https://www.electronforge.io/config/plugins/vite
export default defineConfig({
  // main process static assets
  //  ./assets dir is copied to .vite/build dir
  publicDir: './assets',
  build: {
    copyPublicDir: true,
    sourcemap: true,
  },
});
