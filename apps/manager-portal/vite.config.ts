import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ command }) => ({
  plugins: [react()],
  // Served by nginx under /manager/ in the single-server deploy.
  base: command === 'build' ? '/manager/' : '/',
  server: { port: 5174, strictPort: true },
  resolve: {
    alias: {
      '@mariox/ui': path.resolve(root, '../../shared/ui/src'),
      '@mariox/types': path.resolve(root, '../../shared/types/src'),
      '@mariox/utils': path.resolve(root, '../../shared/utils/src'),
    },
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
}));
