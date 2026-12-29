import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Layouttests sind auf langsamen CI-Runnern deutlich träger als lokal.
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
