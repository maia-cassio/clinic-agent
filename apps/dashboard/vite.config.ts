import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Served by the agent at /painel (only when DASHBOARD_PASSWORD is set).
export default defineConfig({
  base: '/painel/',
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { port: 5174, proxy: { '/admin': 'http://localhost:3000' } },
});
