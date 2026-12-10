import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { authRouter, requireAuth } from './auth/auth.js';
import type { LLM } from './chat/llm.js';
import { ChatService } from './chat/service.js';
import type { DB } from './db/index.js';
import { DocumentService } from './documents/service.js';
import { HttpError } from './lib/util.js';
import type { Embedder } from './retrieval/embeddings.js';
import { Retriever } from './retrieval/search.js';
import { conversationsRouter, documentsRouter } from './routes.js';

export interface AppDeps {
  db: DB;
  embedder: Embedder;
  llm: LLM;
}

export function createApp({ db, embedder, llm }: AppDeps) {
  const docs = new DocumentService(db, embedder, llm);
  const chat = new ChatService(db, new Retriever(db, embedder), llm);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, llm: llm.available ? llm.model : null });
  });

  app.use('/api/auth', authRouter(db, (userId) => docs.deleteAccount(userId)));
  app.use('/api/documents', requireAuth(db), documentsRouter(docs));
  app.use('/api/conversations', requireAuth(db), conversationsRouter(chat));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found', 'not_found')));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      return res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid request', code: 'invalid_request' });
    }
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code });
    if ((err as { type?: string }).type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON body', code: 'invalid_json' });
    }
    console.error('[api] unhandled', err);
    res.status(500).json({ error: 'Internal server error', code: 'internal' });
  });

  return { app, docs, chat };
}
