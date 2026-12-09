import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    // Preview exposes HTTPS/WSS publicly while the app listens on port 3000.
    hmr: {
      protocol: 'wss',
      clientPort: 443,
    },
  },
  build: {
    target: 'es2022',
  },
});
