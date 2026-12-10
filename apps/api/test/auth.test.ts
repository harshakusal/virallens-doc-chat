import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { setup, signup } from './helpers.js';

describe('auth', () => {
  it('signs up, reads the session, logs out', async () => {
    const { app } = setup();
    const agent = await signup(app, 'a@example.com');
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('a@example.com');
    await agent.post('/api/auth/logout');
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('sets an httpOnly session cookie', async () => {
    const { app } = setup();
    const res = await request(app).post('/api/auth/signup').send({ email: 'c@example.com', password: 'longenough1' });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/dc_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('rejects duplicate emails case-insensitively and weak passwords', async () => {
    const { app } = setup();
    await signup(app, 'dup@example.com');
    const dup = await request(app).post('/api/auth/signup').send({ email: 'DUP@example.com', password: 'whatever123' });
    expect(dup.status).toBe(409);
    const weak = await request(app).post('/api/auth/signup').send({ email: 'x@example.com', password: 'short' });
    expect(weak.status).toBe(400);
  });

  it('rejects wrong passwords with a generic message', async () => {
    const { app } = setup();
    await signup(app, 'b@example.com');
    const bad = await request(app).post('/api/auth/login').send({ email: 'b@example.com', password: 'wrong-password' });
    const missing = await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password' });
    expect(bad.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(bad.body.error).toBe(missing.body.error);
  });

  it('requires auth on every data route', async () => {
    const { app } = setup();
    for (const path of ['/api/documents', '/api/conversations']) {
      expect((await request(app).get(path)).status).toBe(401);
    }
    const forged = await request(app).get('/api/documents').set('Cookie', 'dc_session=eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.');
    expect(forged.status).toBe(401);
  });
});
