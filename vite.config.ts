import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
// Vite root is web/ so the Node server only ever serves web/dist (and web/public).
const root = fileURLToPath(new URL('./web', import.meta.url));
const server = process.env.DEV_API_ORIGIN ?? 'http://127.0.0.1:8798';
export default defineConfig({
  root,
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': resolve(root, 'src') } },
  build: {
    rollupOptions: { input: { main: resolve(root, 'index.html'), admin: resolve(root, 'admin/index.html') } },
    sourcemap: false,
  },
  server: {
    port: 5173,
    strictPort: false,
    proxy: { '/api': { target: server, changeOrigin: false }, '/health': { target: server, changeOrigin: false } },
  },
});
