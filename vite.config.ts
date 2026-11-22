import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      target: 'es2022',
      sourcemap: process.env.NODE_ENV !== 'production',
      rollupOptions: {
        output: {
          // GA: manual chunks split the heavy libraries into separate bundles
          // so the main app bundle stays small and each chunk is cached
          // independently across deploys. Vite 8 / rolldown expects a
          // function form of manualChunks.
          manualChunks(id: string) {
            if (id.includes('node_modules')) {
              if (id.includes('react') || id.includes('react-dom') || id.includes('scheduler')) {
                return 'react';
              }
              if (id.includes('firebase')) return 'firebase';
              if (id.includes('motion')) return 'motion';
              if (id.includes('lucide-react')) return 'lucide-react';
            }
            return undefined;
          },
        },
      },
      chunkSizeWarningLimit: 600,
    },
  };
});