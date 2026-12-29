import { defineConfig } from 'vitest/config';

/**
 * Deliberately separate from vite.config.ts: the PWA plugin has nothing to contribute to a
 * pure-arithmetic suite and would only add startup work. Specs live in tests/ rather than src/
 * because tsconfig.json includes only src, and `tsc -b` must not try to type-check test files
 * against DOM globals.
 */
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
