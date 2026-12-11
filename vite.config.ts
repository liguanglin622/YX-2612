import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  // GitHub Pages serves the project under /YX-2612/. A relative base keeps
  // the build portable to Pages, custom domains and local previews alike.
  base: command === 'build' ? './' : '/',
  server: {
    host: true,
    port: 5173,
  },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 900,
  },
}));
