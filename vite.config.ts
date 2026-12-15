import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { APP_NAME } from './src/shared/brand.ts';

// Builds the React app (src/web) into dist/web, which wrangler serves as static assets.
export default defineConfig({
  root: 'src/web',
  plugins: [
    react(),
    // The product name lives only in src/shared/brand.ts; index.html says %APP_NAME%.
    { name: 'app-name', transformIndexHtml: (html) => html.replaceAll('%APP_NAME%', APP_NAME) },
  ],
  // Every asset (fonts, the mark, the landscape art) stays a file, never an inlined data URL.
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    // Two entries: the app, and the static (script-free) marketing home page.
    rollupOptions: {
      input: {
        app: fileURLToPath(new URL('./src/web/index.html', import.meta.url)),
        home: fileURLToPath(new URL('./src/web/home.html', import.meta.url)),
      },
    },
  },
});
