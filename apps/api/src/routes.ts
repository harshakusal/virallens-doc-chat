import { Router } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import type { ChatService } from './chat/service.js';
import { config } from './config.js';
import type { DocumentService } from './documents/service.js';
import { ah, HttpError } from './lib/util.js';

const userKey = (req: { userId?: string; ip?: string }) => req.userId ?? ipKeyGenerator(req.ip ?? '0.0.0.0');

export function documentsRouter(docs: DocumentService): Router {
  const r = Router();
  const upload = multer({
    storage: multer.memoryStorage(), // files are parsed in memory and never written to disk
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
  });
  const uploadLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: config.env === 'test' ? 10_000 : 60,
    keyGenerator: userKey,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Upload limit reached. Try again later.' },
  });

  r.get('/', (req, res) => {
    res.json({ documents: docs.list(req.userId!) });
  });

  r.post(
    '/',
    uploadLimiter,
    (req, res, next) =>
      upload.single('file')(req, res, (err: unknown) => {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          return next(new HttpError(413, `File is too large. The limit is ${config.maxUploadMb} MB.`, 'too_large'));
        }
        next(err);
      }),
    (req, res) => {
      if (!req.file) throw new HttpError(400, 'Attach a file in the "file" field.', 'no_file');
      const documentId = typeof req.body?.documentId === 'string' && req.body.documentId ? req.body.documentId : undefined;
      // multer decodes filenames as latin1; restore UTF-8 names (e.g. "Política.pdf").
      const originalname = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
      const result = docs.upload(req.userId!, { ...req.file, originalname }, documentId);
      res.status(result.unchanged ? 200 : 202).json({ ...result, document: docs.get(req.userId!, result.documentId) });
    },
  );

  r.get('/:id', (req, res) => {
    res.json({ document: docs.get(req.userId!, req.params.id!) });
  });

  r.delete('/:id', (req, res) => {
    res.json(docs.delete(req.userId!, req.params.id!));
  });

  return r;
}

const askSchema = z.object({
  content: z.string().trim().min(1, 'Ask a question').max(2000, 'Questions are limited to 2,000 characters'),
  documentIds: z.array(z.string().uuid()).max(200).optional(),
});

export function conversationsRouter(chat: ChatService): Router {
  const r = Router();
  const askLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: config.env === 'test' ? 10_000 : 20,
    keyGenerator: userKey,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'You are asking too quickly. Wait a few seconds.' },
  });

  r.get('/', (req, res) => {
    res.json({ conversations: chat.listConversations(req.userId!) });
  });

  r.post('/', (req, res) => {
    res.status(201).json({ conversation: chat.createConversation(req.userId!) });
  });

  r.get('/:id', (req, res) => {
    res.json({ conversation: chat.getConversation(req.userId!, req.params.id!) });
  });

  r.patch('/:id', (req, res) => {
    const { title } = z.object({ title: z.string().trim().min(1).max(120) }).parse(req.body);
    chat.renameConversation(req.userId!, req.params.id!, title);
    res.json({ ok: true });
  });

  r.delete('/:id', (req, res) => {
    chat.deleteConversation(req.userId!, req.params.id!);
    res.json({ ok: true });
  });

  /**
   * Ask a question. Responds with Server-Sent Events when the client sends
   * `Accept: text/event-stream` (token streaming), otherwise plain JSON.
   */
  r.post(
    '/:id/messages',
    askLimiter,
    ah(async (req, res) => {
      const { content, documentIds } = askSchema.parse(req.body);
      const userId = req.userId!;
      const conversationId = req.params.id!;
      const wantsStream = (req.headers.accept ?? '').includes('text/event-stream');

      if (!wantsStream) {
        const result = await chat.ask(userId, conversationId, content, documentIds);
        return res.json(result);
      }

      chat.getConversation(userId, conversationId); // 404 before we start streaming
      const abort = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abort.abort();
      });
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      try {
        const result = await chat.ask(userId, conversationId, content, documentIds, {
          onStage: (stage) => send('stage', { stage }),
          onToken: (t) => send('token', { t }),
          signal: abort.signal,
        });
        send('done', result);
      } catch (err) {
        send('error', { error: err instanceof HttpError ? err.message : 'Something went wrong' });
      }
      res.end();
    }),
  );

  return r;
}
