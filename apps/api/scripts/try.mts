import { makePolicyPdf, makeDocx } from '../test/fixtures.ts';
import { parsePdf } from '../src/ingest/pdf.ts';
import { parseDocx } from '../src/ingest/text.ts';
import { chunkPages } from '../src/ingest/chunker.ts';
const p = await parsePdf(await makePolicyPdf({withInjection:true}));
console.log(JSON.stringify(p,null,1).slice(0,2500));
console.log(chunkPages(p.pages));
const d = await parseDocx(await makeDocx());
console.log(JSON.stringify(d.pages), chunkPages(d.pages));
