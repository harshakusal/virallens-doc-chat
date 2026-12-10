import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 30_000,
    env: { NODE_ENV: 'test', EMBEDDING_PROVIDER: 'hash', LLM_API_KEY: 'unused', OPENROUTER_API_KEY: '', RETRIEVAL_MIN_SIMILARITY: '0.15' },
  },
});
