import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const env = process.env;

function int(name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

const dataDir = path.resolve(env.DATA_DIR ?? path.join(process.cwd(), 'data'));

/**
 * JWT secret: taken from JWT_SECRET if set. Otherwise we generate a random one and
 * keep it in the (git-ignored) data dir, so sessions survive restarts and nobody
 * has to invent a secret before the first run. There is never a hard-coded default.
 */
function resolveJwtSecret(): string {
  if (env.JWT_SECRET && env.JWT_SECRET.length >= 32) return env.JWT_SECRET;
  if (env.NODE_ENV === 'test') return 'test-secret-test-secret-test-secret-123';
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, '.jwt-secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  if (env.NODE_ENV === 'production') console.warn('[config] JWT_SECRET not set: generated one and stored it in the data volume.');
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

export const config = {
  env: env.NODE_ENV ?? 'development',
  isProd: env.NODE_ENV === 'production',
  port: int('PORT', 4000),
  dataDir,
  dbFile: env.DB_FILE ?? path.join(dataDir, 'docuchat.db'),
  jwtSecret: resolveJwtSecret(),
  sessionDays: int('SESSION_DAYS', 7),
  cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : env.NODE_ENV === 'production',
  maxUploadMb: int('MAX_UPLOAD_MB', 25),
  maxDocsPerUser: int('MAX_DOCS_PER_USER', 200),
  llm: {
    // Any OpenAI-compatible chat completions endpoint (OpenAI, OpenRouter, Groq, Ollama, vLLM...)
    baseUrl: (env.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
    apiKey: env.LLM_API_KEY ?? env.OPENROUTER_API_KEY ?? env.OPENAI_API_KEY ?? '',
    model: env.LLM_MODEL ?? 'google/gemma-4-31b-it:free',
    timeoutMs: int('LLM_TIMEOUT_MS', 90_000),
    // Tried in order when the primary model is rate-limited or down.
    fallbackModels: (env.LLM_FALLBACK_MODELS ?? 'google/gemma-4-26b-a4b-it:free,nvidia/nemotron-3-ultra-550b-a55b:free')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  embeddings: {
    // "local" = on-device ONNX model (document text never leaves the server); "hash" = tests only
    provider: (env.EMBEDDING_PROVIDER ?? 'local') as 'local' | 'hash',
    model: env.EMBEDDING_MODEL ?? 'Xenova/bge-small-en-v1.5',
    cacheDir: env.MODEL_CACHE_DIR ?? path.join(dataDir, 'models'),
  },
  retrieval: {
    topK: int('RETRIEVAL_TOP_K', 6),
    // Below this cosine similarity (and with no strong keyword hit) we refuse instead of guessing.
    minSimilarity: Number(env.RETRIEVAL_MIN_SIMILARITY ?? 0.55),
  },
} as const;

export type AppConfig = typeof config;
