import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        // Worker tests: run inside the Workers runtime with a local D1/R2.
        plugins: [
          cloudflareTest(async () => {
            const migrations = await readD1Migrations('./migrations');
            return {
              wrangler: { configPath: './wrangler.jsonc' },
              miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
            };
          }),
        ],
        test: {
          name: 'worker',
          include: ['tests/**/*.test.ts'],
          setupFiles: ['./tests/apply-migrations.ts'],
        },
      },
      {
        // React tests: jsdom.
        plugins: [react()],
        test: {
          name: 'web',
          include: ['src/web/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
        },
      },
    ],
  },
});
