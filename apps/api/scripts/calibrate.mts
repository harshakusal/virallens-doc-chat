// Prints retrieval similarities for relevant vs irrelevant questions with the real embedding model.
import { openDb } from '../src/db/index.ts';
import { LocalEmbedder } from '../src/retrieval/embeddings.ts';
import { Retriever } from '../src/retrieval/search.ts';
import { DocumentService } from '../src/documents/service.ts';
import { makePolicyPdf, makeDocx } from '../test/fixtures.ts';

const db = openDb(':memory:');
const emb = new LocalEmbedder('Xenova/bge-small-en-v1.5', '../../.model-cache');
const docs = new DocumentService(db, emb, { available: false, model: 'none', complete: async () => '' });
db.prepare(`INSERT INTO users (id,email,password_hash) VALUES ('u','u@x','x')`).run();
docs.upload('u', { originalname: 'plans.pdf', buffer: await makePolicyPdf(), size: 1 });
docs.upload('u', { originalname: 'travel.docx', buffer: await makeDocx(), size: 1 });
docs.upload('u', { originalname: 'hr.txt', buffer: Buffer.from('Employees accrue 1.5 days of paid leave per month of service. Unused leave up to 10 days carries over to the next year.'), size: 1 });
await docs.queue.idle();
const r = new Retriever(db, emb);
for (const q of [
  'What is the annual fee for the Standard plan?',
  'How long are backups kept?',
  'Can I get a refund if I cancel?',
  'daily allowance for tier 2 city',
  'how much leave do I get',
  'What is the capital of France?',
  'Who won the 2022 football world cup?',
  'What is the CEO salary?',
  'how to bake a chocolate cake',
]) {
  const res = await r.search('u', q, { topK: 3 });
  console.log(q.padEnd(50), res.map((c) => `${c.similarity.toFixed(3)}${c.keywordRank ? '*' + c.keywordRank : ''} ${c.documentName}`).join(' | '));
}
