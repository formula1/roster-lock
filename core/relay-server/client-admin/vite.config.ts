import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// `vite build` is the standalone admin client the relay serves (index.html
// -> src/standalone). The library a host app imports is `build:lib`.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./test/setup.ts'],
  },
});
