import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 30_000,
    env: { NODE_ENV: 'test', EMBEDDING_PROVIDER: 'hash', LLM_API_KEY: '' },
  },
});
