import { defineConfig } from 'vitest/config';

/**
 * On-demand template generators (`tools/*.generate.ts`). Kept out of the
 * default config so that `vitest run` / `pnpm test` never writes source files.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tools/*.generate.ts'],
  },
});
