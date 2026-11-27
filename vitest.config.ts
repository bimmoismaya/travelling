import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  test: { setupFiles: ['tests/setup.ts'], globalSetup: ['tests/global-setup.ts'], include: ['tests/**/*.test.ts'], fileParallelism: false, testTimeout: 30000 },
});
