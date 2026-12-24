import type { ConfigEnv, PluginOption, UserConfig } from 'vite';
import { defineConfig } from 'vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';
import svgr from "vite-plugin-svgr";
import dotenv from 'dotenv';
import { pluginExposeRenderer } from './vite.base.config.js';

// applies env vars from .env file(s)
dotenv.config();

console.log("vite.renderer.config.ts");

// https://vitejs.dev/config
export default defineConfig((env) => {
  const forgeEnv = env as ConfigEnv<'renderer'>;
  const { root, mode, forgeConfigSelf } = forgeEnv;
  const name = forgeConfigSelf?.name ?? '';

  const plugins: PluginOption[] = []
  if(process.env.NODE_ENV !== 'test') {
    plugins.push(pluginExposeRenderer(name))
  }
  plugins.push(vanillaExtractPlugin(), svgr())
  console.log("vite.renderer.config.ts plugins: ", plugins);

  return {
    root,
    mode,
    base: './',
    build: {
      outDir: `.vite/renderer/${name}`,
      publicDir: 'assets'
    },
    plugins,
    resolve: {
      preserveSymlinks: true,
    },
    clearScreen: false,
    define: {
      'import.meta.env.KINDNODE_ENV': JSON.stringify(process.env.KINDNODE_ENV),
    }
  } as UserConfig;
});
