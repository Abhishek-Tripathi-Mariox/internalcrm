import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ command }) => ({
  plugins: [react()],
  // Production builds are served by nginx under /ceo/ (single-server deploy);
  // dev keeps '/' so localhost:5176 works unchanged.
  base: command === 'build' ? '/ceo/' : '/',
  // 5176 because 5173 is commonly taken by other Vite projects on this machine.
  server: { port: 5176, strictPort: true },
  resolve: {
    alias: {
      '@mariox/ui': path.resolve(root, '../../shared/ui/src'),
      '@mariox/types': path.resolve(root, '../../shared/types/src'),
      '@mariox/utils': path.resolve(root, '../../shared/utils/src'),
    },
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
}));
