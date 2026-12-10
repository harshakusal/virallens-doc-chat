import request from 'supertest';
import { createApp } from '../src/app.js';
import type { ChatMessage, CompleteOptions, LLM } from '../src/chat/llm.js';
import { openDb } from '../src/db/index.js';
import { HashEmbedder } from '../src/retrieval/embeddings.js';

export class FakeLLM implements LLM {
  available = true;
  model = 'fake';
  calls: ChatMessage[][] = [];
  constructor(public reply: (messages: ChatMessage[]) => string = () => 'OK') {}
  async complete(messages: ChatMessage[], opts: CompleteOptions = {}) {
    this.calls.push(messages);
    const out = this.reply(messages);
    if (opts.onToken) for (const t of out.match(/.{1,8}/gs) ?? []) opts.onToken(t);
    return out;
  }
  /** The calls that were answer generations (not condense/brief calls). */
  get answerCalls() {
    return this.calls.filter((m) => m[0]?.content.startsWith('You are DocuChat'));
  }
}

/** Embedder whose passage embedding can be paused, to observe the "processing" state. */
export class GatedEmbedder extends HashEmbedder {
  private release: (() => void) | null = null;
  private gate: Promise<void> | null = null;
  hold() {
    this.gate = new Promise((r) => (this.release = r));
  }
  open() {
    this.release?.();
    this.gate = null;
  }
  override async embedPassages(texts: string[]) {
    if (this.gate) await this.gate;
    return super.embedPassages(texts);
  }
}

export function setup(llm: LLM = new FakeLLM(), embedder: HashEmbedder = new HashEmbedder()) {
  const db = openDb(':memory:');
  const { app, docs } = createApp({ db, embedder, llm });
  return { app, db, docs, llm };
}

let n = 0;
export async function signup(app: Parameters<typeof request.agent>[0], email = `user${++n}@example.com`) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/signup').send({ email, password: 'correct horse battery' });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

export async function uploadText(
  agent: ReturnType<typeof request.agent>,
  name: string,
  text: string | Buffer,
  documentId?: string,
) {
  const req = agent.post('/api/documents').attach('file', Buffer.isBuffer(text) ? text : Buffer.from(text), name);
  if (documentId) req.field('documentId', documentId);
  return req;
}

export async function ask(agent: ReturnType<typeof request.agent>, content: string, documentIds?: string[]) {
  const convo = await agent.post('/api/conversations').send({});
  const res = await agent.post(`/api/conversations/${convo.body.conversation.id}/messages`).send({ content, documentIds });
  return { conversationId: convo.body.conversation.id as string, ...res.body, status: res.status };
}
