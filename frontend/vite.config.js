import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 18420,
    strictPort: true,
    // Same API paths as server.js, which does this job outside development.
    proxy: { '^/(api|admin|health)(/|\\?|$)': process.env.BACKEND_URL ?? 'http://localhost:3000' },
  },
});
