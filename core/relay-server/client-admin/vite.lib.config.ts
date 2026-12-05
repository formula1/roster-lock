import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The library a host app imports (`build:lib`): one ESM file, so it loads in
// Node (vitest, SSR) as well as in bundlers - tsc's per-file output keeps
// extensionless relative imports, which Node's ESM loader rejects. React and
// the router stay external: the host's copies must be the ones used.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist-lib',
    emptyOutDir: false,
    lib: {
      entry: 'src/index.tsx',
      formats: ['es'],
      fileName: () => 'index.js',
    },
    rollupOptions: {
      external: ['react', 'react/jsx-runtime', 'react-dom', 'react-router'],
    },
  },
});
