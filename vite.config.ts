import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Builds the React app (src/web) into dist/web, which wrangler serves as static assets.
export default defineConfig({
  root: 'src/web',
  plugins: [react()],
  build: { outDir: '../../dist/web', emptyOutDir: true },
});
