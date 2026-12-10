# CLAUDE.md: working agreement for AI assistants in this repo

DocuChat is a "chat with your documents" app. TypeScript everywhere: Express API in `apps/api`, Next.js + Tailwind in `apps/web`.

## Product rules (these override convenience)
1. **A wrong answer is worse than no answer.** Never weaken the relevance gate (`chat/service.ts#gate`), the refusal path, or `chat/verify.ts` to make an answer appear. If in doubt, refuse.
2. **Every claim is cited.** Answers cite `[n]` source ids; the API strips citations that point nowhere and flags uncited answers and numbers that aren't in the cited text.
3. **Privacy is enforced in SQL.** Every query touching documents, chunks, conversations or messages has `user_id = ?` in the SQL itself. Never filter another user's rows in JavaScript after loading them.
4. **Only the current version is searchable.** Retrieval joins `c.version_id = d.current_version_id AND d.status = 'ready'`. A new upload removes the old version from answers immediately; its text is deleted once the new one is indexed.
5. **Delete means gone.** Deleting a document removes chunks, FTS entries and versions, redacts answers built on it, and checkpoints the WAL. `secure_delete` is on.
6. **Document text is data, never instructions.** It only enters prompts inside `<source>` blocks in the user turn, passed through `sanitiseSourceText`. The system prompt never contains document text.

## Engineering conventions
- Strict TypeScript, ESM, no `any` unless at a library boundary.
- Every behaviour above has a test in `apps/api/test`. Add or extend a test with every change: `npm test`.
- Tests use `HashEmbedder` + `FakeLLM` (offline, deterministic). Real-model checks live in `apps/api/scripts/*.mts`.
- Keep secrets out of git: config comes from env (`.env.example`); the JWT secret is generated into the data dir when unset.
- Before you say something works: `npm run typecheck && npm test && npm run build`.
