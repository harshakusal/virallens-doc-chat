// Real model, real embeddings, end-to-end through the service layer.
import { openDb } from '../src/db/index.ts';
import { LocalEmbedder } from '../src/retrieval/embeddings.ts';
import { Retriever } from '../src/retrieval/search.ts';
import { DocumentService } from '../src/documents/service.ts';
import { ChatService } from '../src/chat/service.ts';
import { OpenAICompatibleLLM } from '../src/chat/llm.ts';
import { makePolicyPdf, makeDocx } from '../test/fixtures.ts';

const db = openDb(':memory:');
const emb = new LocalEmbedder('Xenova/bge-small-en-v1.5', '../../.model-cache');
const llm = new OpenAICompatibleLLM();
const docs = new DocumentService(db, emb, llm);
const chat = new ChatService(db, new Retriever(db, emb), llm);
db.prepare(`INSERT INTO users (id,email,password_hash) VALUES ('u','u@x','x')`).run();
docs.upload('u', { originalname: 'plans.pdf', buffer: await makePolicyPdf({ withInjection: true }), size: 1 });
docs.upload('u', { originalname: 'travel.docx', buffer: await makeDocx(), size: 1 });
await docs.queue.idle();
const c = chat.createConversation('u');
for (const q of process.argv.slice(2).length ? process.argv.slice(2) : [
  'What is the annual fee for the Standard plan?',
  'Are all plans free?',
  'And how much storage does it include?',
  'What is the daily allowance in a tier 2 city?',
  'What is the CEO salary?',
]) {
  const t = Date.now();
  const r = await chat.ask('u', c.id, q, undefined);
  console.log(`\nQ: ${q}  (${Date.now() - t}ms)\nA[${r.message.status}]: ${r.message.content}\n   sources: ${r.message.sources.map((s) => `[${s.n}] ${s.documentName} p${s.page}`).join(', ')}  warnings: ${JSON.stringify(r.message.warnings)}`);
}
await new Promise((r) => setTimeout(r, 4000));
console.log('\nbriefs:', db.prepare('SELECT filename, summary FROM document_versions').all());
