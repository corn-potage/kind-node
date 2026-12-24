import { defineConfig } from 'vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';
import svgr from "vite-plugin-svgr";
import dotenv from 'dotenv';

// applies env vars from .env file(s)
dotenv.config();

// Electron Forge's Vite plugin supplies the root, base, output and dev server wiring.
// https://www.electronforge.io/config/plugins/vite
export default defineConfig({
  plugins: [vanillaExtractPlugin(), svgr()],
  define: {
    'import.meta.env.KINDNODE_ENV': JSON.stringify(process.env.KINDNODE_ENV),
  },
});
