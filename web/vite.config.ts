import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/folio/',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/folio/api': {
        target: 'http://127.0.0.1:18090',
        changeOrigin: false,
      },
      '/folio/healthz': {
        target: 'http://127.0.0.1:18090',
        changeOrigin: false,
      },
    },
  },
});
