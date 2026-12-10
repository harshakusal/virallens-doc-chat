import bcrypt from 'bcryptjs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import type { DB } from '../db/index.js';
import { ah, HttpError, newId } from '../lib/util.js';

declare module 'express-serve-static-core' {
  interface Request {
    userId?: string;
  }
}

export const SESSION_COOKIE = 'dc_session';

const credentials = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
});

// Constant-time-ish login: compare against a dummy hash when the user does not exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: `${config.sessionDays}d`,
  });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: config.sessionDays * 24 * 3600 * 1000,
    path: '/',
  });
}

export function requireAuth(db: DB) {
  const userExists = db.prepare('SELECT 1 FROM users WHERE id = ?');
  return (req: Request, _res: Response, next: NextFunction) => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) return next(new HttpError(401, 'Please sign in', 'unauthenticated'));
    try {
      const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as { sub?: string };
      if (!payload.sub || !userExists.get(payload.sub)) throw new Error('unknown user');
      req.userId = payload.sub;
      next();
    } catch {
      next(new HttpError(401, 'Your session has expired. Please sign in again.', 'unauthenticated'));
    }
  };
}

export function authRouter(db: DB, onDeleteAccount: (userId: string) => void): Router {
  const r = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.env === 'test' ? 1000 : 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Try again in a few minutes.' },
  });

  r.post(
    '/signup',
    limiter,
    ah(async (req, res) => {
      const { email, password } = credentials.parse(req.body);
      const exists = db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);
      if (exists) throw new HttpError(409, 'An account with this email already exists. Sign in instead.', 'email_taken');
      const id = newId();
      const hash = await bcrypt.hash(password, 12);
      db.prepare('INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)').run(id, email, hash);
      setSession(res, id);
      res.status(201).json({ user: { id, email } });
    }),
  );

  r.post(
    '/login',
    limiter,
    ah(async (req, res) => {
      const { email, password } = credentials.parse(req.body);
      const user = db.prepare('SELECT id, email, password_hash FROM users WHERE email = ?').get(email) as
        | { id: string; email: string; password_hash: string }
        | undefined;
      const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
      if (!user || !ok) throw new HttpError(401, 'Incorrect email or password', 'bad_credentials');
      setSession(res, user.id);
      res.json({ user: { id: user.id, email: user.email } });
    }),
  );

  r.post('/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  r.get('/me', requireAuth(db), (req, res) => {
    const user = db.prepare('SELECT id, email, created_at FROM users WHERE id = ?').get(req.userId);
    res.json({ user });
  });

  // Right to be forgotten: deletes the account and every document, chunk and conversation.
  r.delete(
    '/account',
    requireAuth(db),
    ah(async (req, res) => {
      const { password } = z.object({ password: z.string() }).parse(req.body);
      const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.userId) as { password_hash: string };
      if (!(await bcrypt.compare(password, user.password_hash))) throw new HttpError(401, 'Incorrect password', 'bad_credentials');
      onDeleteAccount(req.userId!);
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      res.json({ ok: true });
    }),
  );

  return r;
}
