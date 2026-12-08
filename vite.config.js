import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 5173,
    headers: {
      'Cache-Control': 'no-cache',
    },
  },
  assetsInclude: ['**/*.wasm', '**/*.cact'],
});

