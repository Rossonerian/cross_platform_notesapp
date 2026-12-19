import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Ships extensionless ESM imports that Node cannot resolve, so let Vite resolve them.
    server: { deps: { inline: ['@material/material-color-utilities'] } },
  },
});
