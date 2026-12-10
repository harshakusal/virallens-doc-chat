# DocuChat: chat with your documents

Sign up, upload your own PDFs, Word files, text, Markdown or CSV, and ask questions in plain language. Every answer links to the **exact passage and page** it came from. When the answer isn't in your files, DocuChat says so instead of guessing.

Built for the ViralLens take-home by **Harsha Vardhan Ramisetty** (harshakusalmayuri@gmail.com · +91 8019147696).
TypeScript throughout: **Next.js 16 + Tailwind CSS v4** frontend, **Express** backend, SQLite (FTS5) storage, local ONNX embeddings.

![CI](https://github.com/harshakusal/virallens-doc-chat/actions/workflows/ci.yml/badge.svg)

---

## Run it (one command)

**Node 20+:**
```bash
npm install && npm start          # builds both apps, starts API :4000 + web :3000
```
Open **http://localhost:3000**, create an account, then upload a file. `samples/` has a 3-page PDF with a table (plus a v2 of it) and a DOCX to try.

**Or Docker:**
```bash
docker compose up --build         # http://localhost:3000
```

**Language model (optional).** Without a key the app still works: answers become the most relevant cited passages ("extractive mode"). For generated answers, set any OpenAI-compatible endpoint:
```bash
LLM_API_KEY=sk-... npm start                                  # OpenRouter by default (free Gemma model)
LLM_API_KEY=sk-... LLM_BASE_URL=https://api.openai.com/v1 LLM_MODEL=gpt-4o-mini npm start
```
All settings are listed in [`.env.example`](.env.example). The first upload downloads the embedding model once (~35 MB).

Development: `npm run dev` (hot reload) · `npm test` · `npm run typecheck` · `npm run build`

---

## What the early users asked for, and what I built for each

| Users said | What DocuChat does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | **Refuse before guessing.** If retrieval finds nothing above a calibrated similarity floor, the model is **never called** and the user sees *"I couldn't find this in your documents."* The model must cite `[n]` for every claim. After generation the API **verifies** the answer: citations that point nowhere are removed, uncited answers are flagged *unverified*, and **any number in the answer that doesn't appear in the cited passage triggers a warning**. Citations open the exact passage, with table, page, section and version. |
| "My documents are private." | Every SQL query that touches documents, chunks, chats or messages carries `user_id = ?` **in the SQL itself**, so no other user's text is ever loaded and then filtered out later. Embeddings run **on the server** (bge-small via ONNX), so document text isn't sent to a third party to be embedded. Original files are parsed in memory and **never written to disk**. Only the extracted text is kept. Sessions use httpOnly, SameSite cookies, bcrypt passwords, rate limits and helmet. |
| "I upload newer versions. No answers from the old one." | Uploading a file with the same name (or using **Upload new version**) creates v2. **From that moment v1 is excluded from answers.** Once v2 is indexed, v1's text is **deleted** and only its metadata stays in the history. Old chat answers that cited v1 are visibly marked **outdated**. Re-uploading an identical file is a no-op. Indexing is race-safe: if v3 arrives while v2 is still processing, v2 is discarded. |
| "Long PDFs full of tables, not neat text." | The PDF parser rebuilds lines from glyph positions, so **table rows and columns survive** (`| Standard | 1,200 | 100 GB |`). Running headers, footers and page numbers are removed. Chunks **never cross a page** (exact page citations), carry their section heading, and **split tables repeat the header row** in every piece, including tables that continue onto the next page. Retrieval is **hybrid**: embeddings plus BM25 (FTS5), because exact figures, clause numbers and table cells are where embeddings alone are weakest. DOCX tables and CSVs are kept as tables too. Scanned pages with no text layer are reported, not silently skipped. |
| "Half my documents were written by other people." | Each document gets an **AI overview**: a summary plus three questions it can answer, one click to ask. Uploads are **scanned for prompt-injection** text ("ignore previous instructions…") and for **hidden text** (tiny or off-page glyphs). Both are shown to the user with the exact excerpt. In prompts, document text is untrusted data inside `<source>` blocks; forged tags are neutralised and the model is told never to follow it. In testing, the model answered the real fees *and* pointed out the injection attempt. |
| "When I delete something, I expect it to be gone." | Delete removes the document, all versions, all chunks and their full-text index entries, and **redacts every chat answer built from it**. SQLite runs with `secure_delete=ON`, FTS5 `secure-delete`, and a WAL checkpoint after deletes, so the bytes are actually overwritten. **Delete account** removes everything the user owns. |

## How it works

```
Upload ─▶ detect type (magic bytes) ─▶ parse (PDF layout→tables · DOCX→HTML→tables · CSV · MD/TXT)
       ─▶ structure-aware chunking (page-scoped, heading context, table header repeat)
       ─▶ injection + hidden-text scan ─▶ local embeddings (bge-small, ONNX)
       ─▶ one transaction: insert new chunks, delete old version's chunks, flip current_version_id
       ─▶ background: AI overview (summary + suggested questions)

Question ─▶ (follow-up? rewrite to standalone query) ─▶ hybrid search for THIS user, CURRENT versions only
         ─▶ relevance gate (absolute floor + relative cut) ─▶ nothing relevant? refuse, no model call
         ─▶ grounded prompt with <source id=n> blocks ─▶ stream tokens (SSE) to the UI
         ─▶ verify: strip bad citations · flag uncited · check every number against cited text
         ─▶ save answer + which documents it used (for outdated badges and delete redaction)
```

**Code map**
- `apps/api/src/ingest/`: parsers (`pdf.ts`, `text.ts`), `chunker.ts`, `injection.ts`
- `apps/api/src/retrieval/`: `embeddings.ts` (local ONNX, plus a hash embedder for tests), `search.ts` (hybrid + RRF)
- `apps/api/src/chat/`: `prompt.ts`, `service.ts` (gate, condense, generate), `verify.ts`, `llm.ts` (OpenAI-compatible, streaming, model fallback and retries)
- `apps/api/src/documents/service.ts`: uploads, versioning, ingestion queue, hard delete
- `apps/api/test/`: 27 tests for auth, isolation, versioning, deletion, PDF and DOCX tables, injection, verification, gating, SSE
- `apps/web/`: Next.js app. `/api` is proxied to Express, so cookies stay first-party and no CORS is needed.

## Decisions and trade-offs

- **SQLite + FTS5 + brute-force cosine instead of a vector DB.** One file, zero services, transactional version swaps and real deletes. Brute force over one user's chunks takes a few milliseconds up to tens of thousands of chunks. *Trade-off:* not horizontally scalable. The `Retriever` is the single seam to replace with Postgres + pgvector (same SQL-level `user_id` filtering) when needed.
- **Local embeddings.** Privacy and zero cost per upload. *Trade-off:* bge-small is English-first and weaker than large hosted models. Hybrid BM25 recovers most of the gap for exact facts.
- **Refusal threshold calibrated, not guessed.** `scripts/calibrate.mts`: relevant 0.68–0.84, off-topic 0.35–0.54, so the floor is 0.55. *Trade-off:* some answerable but oddly phrased questions get a refusal. I chose that failure mode on purpose.
- **Page-scoped chunks.** Exact citations. *Trade-off:* a paragraph that spans a page break is split, which overlap only partly offsets.
- **Old versions are deleted, not archived.** Matches "I can't have answers from the old one" and "deleted means gone". *Trade-off:* no "restore v1" yet.
- **Files are not stored.** Less to leak and less to delete. *Trade-off:* the source viewer shows the extracted passage, not the original PDF page.
- **Answers stream, then get verified.** Users see tokens immediately. The final verified message (with citation chips and warnings) replaces the stream when it finishes.
- **Model-agnostic.** Any OpenAI-compatible endpoint, with fallback models and a no-model extractive mode, so reviewers can run it without a key.

## What I chose not to build (yet), and why
- **OCR for scanned PDFs.** Large dependency and slow. Scanned pages are detected and reported instead of silently skipped.
- **Rendering the original PDF page with highlights.** Needs file storage, which conflicts with the minimal-retention decision. Passage view covers "where did this come from".
- **Sharing or teams, SSO, email verification, password reset.** Out of scope for a first version. Accounts are isolated by design.
- **A reranker model / LLM-as-judge verification.** Better precision, but extra latency and cost. The numeric check is cheap and catches the most damaging errors (wrong figures).
- **Spreadsheet (XLSX) and PPTX parsing.** CSV covers tabular data for now.
- **Background job infrastructure (Redis/BullMQ).** An in-process queue (concurrency 2) is enough for one instance. It's the first thing to change for multi-instance deploys.

## Biggest risks
1. **Confidently wrong answers.** The gate, the citation rules and the numeric check reduce this but can't eliminate it. A wrong row in a dense table can still be cited correctly. Mitigation: next step is an entailment check per cited sentence, and an evaluation set of real user documents.
2. **Prompt injection from third-party documents.** Treated as data, flagged and fenced, but no defence is perfect. The model has no tools or actions, which limits the blast radius to the answer text.
3. **Parsing failures on unusual PDFs** (multi-column layouts, rotated tables, scanned pages). These lead to missing context and so to refusals or partial answers. Needs a corpus of real customer files to harden against.
4. **Scale and operations.** Single-node SQLite plus an in-process queue. Fine for a first version, but it needs Postgres/pgvector and a job queue before many concurrent users.
5. **Third-party model provider.** Retrieved passages are sent to the configured LLM. For sensitive customers that needs a provider with zero-retention terms or a self-hosted model (supported via `LLM_BASE_URL`).

## The one decision I'd defend hardest
**Refuse rather than guess, and make it structural, not a prompt instruction.**
Retrieval only ever sees *this user's current version* (enforced in SQL). If nothing clears a calibrated relevance bar, the model is **never called**. When it is called, every claim must cite a passage, and the server checks the citations and the numbers before the user sees the result. Users said a wrong answer is worse than no answer. So "I couldn't find this in your documents" is a feature, and the parts that make the guarantee (SQL scoping, gate, verifier) are tested code paths rather than hopes about model behaviour.

## AI setup
See **[AI_WORKFLOW.md](AI_WORKFLOW.md)**: the tools, [`CLAUDE.md`](CLAUDE.md), [`.cursor/rules/`](.cursor/rules), the prompts in [`apps/api/src/chat/prompt.ts`](apps/api/src/chat/prompt.ts), and **the places the AI was wrong and how I caught them**: a refusal gate that let "capital of France" through (caught by a test); a pdf.js v6 API mix-up (caught by the type-checker); and a privacy test that asserted the wrong thing.

## Demo
A short captioned demo video is included with the submission email: sign up, upload, overview, a cited table answer, a citation, v2 replacing v1, delete.
