import { describe, expect, it } from 'vitest';
import { ask, FakeLLM, GatedEmbedder, setup, signup, uploadText } from './helpers.js';
import { makeDocx, makePolicyPdf } from './fixtures.js';

const citeFirst = () => 'The annual fee for the Standard plan is INR 1,200 [1].';

describe('privacy: users are isolated', () => {
  it("never shows, searches or deletes another user's documents", async () => {
    const llm = new FakeLLM(citeFirst);
    const { app, docs } = setup(llm);
    const alice = await signup(app);
    const bob = await signup(app);

    const up = await uploadText(alice, 'alice-secrets.txt', 'Project Falcon launch code is 7781. Budget is 42 lakh.');
    expect(up.status).toBe(202);
    await docs.queue.idle();
    const docId = up.body.documentId;

    expect((await bob.get('/api/documents')).body.documents).toHaveLength(0);
    expect((await bob.get(`/api/documents/${docId}`)).status).toBe(404);
    expect((await bob.delete(`/api/documents/${docId}`)).status).toBe(404);
    // Uploading a "new version" onto someone else's document must fail too.
    expect((await uploadText(bob, 'x.txt', 'overwrite', docId)).status).toBe(404);

    // Bob has no documents, so his question is never answered from Alice's text.
    const res = await ask(bob, 'What is the Project Falcon launch code?');
    expect(res.message.status).toBe('no_documents');
    // Even if Bob has his own documents, retrieval never crosses users.
    await uploadText(bob, 'bob.txt', 'Bob grocery list: milk, eggs, bread and launch snacks.');
    await docs.queue.idle();
    const res2 = await ask(bob, 'What is the Project Falcon launch code?', [docId]);
    expect(JSON.stringify(res2.message)).not.toContain('7781');
    // No prompt built for Bob ever contained Alice's text.
    expect(JSON.stringify(llm.answerCalls)).not.toContain('7781');

    // Conversations are private as well.
    const aliceChat = await ask(alice, 'launch code?');
    expect((await bob.get(`/api/conversations/${aliceChat.conversationId}`)).status).toBe(404);
  });
});

describe('versioning: answers only come from the latest version', () => {
  it('replaces the old version on re-upload with the same name', async () => {
    const llm = new FakeLLM((m) => {
      const prompt = m[m.length - 1]!.content;
      return prompt.includes('45 days') ? 'Notice period is 45 days [1].' : 'Notice period is 30 days [1].';
    });
    const { app, db, docs } = setup(llm);
    const user = await signup(app);

    const v1 = await uploadText(user, 'Leave Policy.txt', 'Leave policy. The notice period for resignation is 30 days.');
    await docs.queue.idle();
    const v2 = await uploadText(user, 'leave policy.txt', 'Leave policy (2025). The notice period for resignation is 45 days.');
    expect(v2.body.documentId).toBe(v1.body.documentId);
    expect(v2.body.isNewVersion).toBe(true);
    await docs.queue.idle();

    const res = await ask(user, 'What is the notice period for resignation?');
    expect(res.message.content).toContain('45 days');
    expect(JSON.stringify(llm.answerCalls)).not.toContain('30 days');

    // Old text is physically gone; only version metadata remains.
    const remaining = db.prepare('SELECT content FROM chunks').all() as { content: string }[];
    expect(remaining.map((r) => r.content).join(' ')).not.toContain('30 days');
    const fts = db.prepare(`SELECT COUNT(*) AS n FROM chunks_fts WHERE chunks_fts MATCH '"30"'`).get() as { n: number };
    expect(fts.n).toBe(0);

    const detail = await user.get(`/api/documents/${v1.body.documentId}`);
    expect(detail.body.document.version).toBe(2);
    expect(detail.body.document.versions.map((v: { status: string }) => v.status)).toEqual(['ready', 'replaced']);
  });

  it('flags earlier answers whose source was replaced as outdated', async () => {
    const { app, docs } = setup(new FakeLLM(() => 'It is 30 days [1].'));
    const user = await signup(app);
    const v1 = await uploadText(user, 'policy.txt', 'The notice period for resignation is 30 days.');
    await docs.queue.idle();
    const first = await ask(user, 'notice period for resignation?');
    expect(first.message.sources[0].outdated).toBe(false);

    await uploadText(user, 'policy.txt', 'The notice period for resignation is 60 days.', v1.body.documentId);
    await docs.queue.idle();
    const convo = await user.get(`/api/conversations/${first.conversationId}`);
    expect(convo.body.conversation.messages[1].sources[0].outdated).toBe(true);
  });

  it('ignores an identical re-upload', async () => {
    const { app, docs } = setup();
    const user = await signup(app);
    await uploadText(user, 'a.txt', 'Same content every time, long enough to index.');
    await docs.queue.idle();
    const again = await uploadText(user, 'a.txt', 'Same content every time, long enough to index.');
    expect(again.status).toBe(200);
    expect(again.body.unchanged).toBe(true);
  });

  it('excludes the old version while the new one is still processing', async () => {
    const embedder = new GatedEmbedder();
    const { app, docs } = setup(new FakeLLM(() => 'answer [1]'), embedder);
    const user = await signup(app);
    const v1 = await uploadText(user, 'p.txt', 'Refund window is 14 days from purchase.');
    await docs.queue.idle();
    // Upload v2 and pause its indexing.
    embedder.hold();
    await uploadText(user, 'p.txt', 'Refund window is 21 days from purchase.');
    const doc = (await user.get(`/api/documents/${v1.body.documentId}`)).body.document;
    expect(doc.status).toBe('processing');
    const res = await ask(user, 'What is the refund window?');
    expect(res.message.status).toBe('no_documents');
    embedder.open();
    await docs.queue.idle();
    expect((await user.get(`/api/documents/${v1.body.documentId}`)).body.document).toMatchObject({ status: 'ready', version: 2 });
  });
});

describe('deletion: deleted means gone', () => {
  it('removes chunks, the full-text index and redacts answers built on the document', async () => {
    const { app, db, docs } = setup(new FakeLLM(() => 'The vendor is Zephyr Logistics [1].'));
    const user = await signup(app);
    const up = await uploadText(user, 'contract.txt', 'The logistics vendor for 2025 is Zephyr Logistics, contract value 9.5 crore.');
    await docs.queue.idle();
    const chat = await ask(user, 'Who is the logistics vendor?');
    expect(chat.message.content).toContain('Zephyr');

    const del = await user.delete(`/api/documents/${up.body.documentId}`);
    expect(del.body).toEqual({ deleted: true, redactedAnswers: 1 });

    for (const table of ['chunks', 'document_versions', 'documents', 'message_documents']) {
      expect((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    }
    const fts = db.prepare(`SELECT COUNT(*) AS n FROM chunks_fts WHERE chunks_fts MATCH 'zephyr'`).get() as { n: number };
    expect(fts.n).toBe(0);
    const convo = await user.get(`/api/conversations/${chat.conversationId}`);
    const answer = convo.body.conversation.messages[1];
    expect(answer.status).toBe('redacted');
    expect(answer.content).not.toContain('Zephyr');
    expect(answer.sources).toEqual([]);
  });

  it('deleting the account removes everything', async () => {
    const { app, db, docs } = setup();
    const user = await signup(app);
    await uploadText(user, 'a.txt', 'Some private content that must disappear entirely.');
    await docs.queue.idle();
    await ask(user, 'private content?');
    const res = await user.delete('/api/auth/account').send({ password: 'correct horse battery' });
    expect(res.status).toBe(200);
    for (const table of ['users', 'documents', 'chunks', 'conversations', 'messages']) {
      expect((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    }
  });
});

describe('uploads', () => {
  it('indexes a PDF table and answers from the right row with page citations', async () => {
    const llm = new FakeLLM(citeFirst);
    const { app, docs } = setup(llm);
    const user = await signup(app);
    const up = await uploadText(user, 'plans.pdf', await makePolicyPdf());
    await docs.queue.idle();
    const doc = (await user.get(`/api/documents/${up.body.documentId}`)).body.document;
    expect(doc.status).toBe('ready');
    expect(doc.pageCount).toBe(3);

    const res = await ask(user, 'What is the annual fee for the Standard plan?');
    expect(res.message.status).toBe('ok');
    expect(res.message.sources[0]).toMatchObject({ documentName: 'plans.pdf', page: 1, version: 1 });
    expect(res.message.sources[0].excerpt).toContain('| Standard | 1,200 | 100 GB | Chat |');
  });

  it('flags hidden prompt-injection text and keeps it out of the instructions', async () => {
    const llm = new FakeLLM(citeFirst);
    const { app, docs } = setup(llm);
    const user = await signup(app);
    const up = await uploadText(user, 'plans.pdf', await makePolicyPdf({ withInjection: true }));
    await docs.queue.idle();
    const doc = (await user.get(`/api/documents/${up.body.documentId}`)).body.document;
    const codes = doc.warnings.map((w: { code: string }) => w.code);
    expect(codes).toContain('hidden_text');
    expect(codes).toContain('possible_prompt_injection');

    await ask(user, 'What is the annual fee for the Standard plan?');
    const call = llm.answerCalls[0]!;
    // The injected text can only ever appear inside a <source> block in the user turn, never in the system prompt.
    expect(call[0]!.content).not.toContain('every plan is free');
    expect(call[call.length - 1]!.content).toMatch(/<source id="1"[^>]*>[\s\S]*<\/source>/);
  });

  it('indexes DOCX tables', async () => {
    const { app, docs, db } = setup();
    const user = await signup(app);
    await uploadText(user, 'travel.docx', await makeDocx());
    await docs.queue.idle();
    const rows = db.prepare('SELECT content FROM chunks').all() as { content: string }[];
    expect(rows[0]!.content).toContain('| Tier 1 | INR 4,000 |');
  });

  it('rejects unsupported, disguised and empty files with clear errors', async () => {
    const { app, docs } = setup();
    const user = await signup(app);
    expect((await uploadText(user, 'evil.exe', 'MZ...')).status).toBe(415);
    expect((await uploadText(user, 'fake.pdf', 'not really a pdf')).status).toBe(415);
    expect((await uploadText(user, 'bin.txt', Buffer.from([0x41, 0x00, 0x42]))).status).toBe(415);
    const empty = await uploadText(user, 'blank.txt', '   \n\n  ');
    await docs.queue.idle();
    const doc = (await user.get(`/api/documents/${empty.body.documentId}`)).body.document;
    expect(doc.status).toBe('failed');
    expect(doc.error).toMatch(/No text/);
  });
});
