import { createApp } from './app.js';
import { createLLM } from './chat/llm.js';
import { config } from './config.js';
import { openDb } from './db/index.js';
import { createEmbedder, LocalEmbedder } from './retrieval/embeddings.js';

const db = openDb(config.dbFile);
const embedder = createEmbedder();
const llm = createLLM();
if (embedder instanceof LocalEmbedder) embedder.warm();

const { app } = createApp({ db, embedder, llm });
const server = app.listen(config.port, () => {
  console.log(`[api] listening on http://localhost:${config.port}`);
  console.log(`[api] llm: ${llm.available ? `${llm.model} via ${config.llm.baseUrl}` : 'NOT CONFIGURED (extractive answers only)'}`);
  console.log(`[api] embeddings: ${config.embeddings.provider} (${config.embeddings.model})`);
});

const shutdown = () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
