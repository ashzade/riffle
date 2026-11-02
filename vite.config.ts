import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // Keep HMR on, but ignore backend-generated data files so JSON writes do not
      // retrigger full-page reloads during feed/metrics persistence.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true'
        ? null
        : {
            ignored: [
              '**/data/metrics.json',
              '**/data/contentPool.json',
              '**/data/*.tmp.*',
            ],
          },
    },
  };
});
