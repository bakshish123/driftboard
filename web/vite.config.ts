import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // Relative, so one build works at a domain root and under a path like /driftboard/.
  base: './',
  plugins: [react()],
  server: { proxy: { '/boards': { target: 'http://localhost:8081', ws: true }, '/healthz': 'http://localhost:8081' } },
});
