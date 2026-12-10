import type { LLM } from '../chat/llm.js';
import { config } from '../config.js';
import type { DB } from '../db/index.js';
import { chunkPages } from '../ingest/chunker.js';
import { scanForInjection } from '../ingest/injection.js';
import { parseDocument, detectType } from '../ingest/parse.js';
import { SUPPORTED_TYPES, UnsupportedDocumentError, type IngestWarning } from '../ingest/types.js';
import { HttpError, newId, parseJson, sha256 } from '../lib/util.js';
import { toBlob, type Embedder } from '../retrieval/embeddings.js';
import { buildBriefPrompt, parseBrief } from '../chat/prompt.js';

export interface DocumentBrief {
  summary: string;
  questions: string[];
}

interface DocRow {
  id: string;
  user_id: string;
  name: string;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  current_version_id: string | null;
  pending_version_id: string | null;
  created_at: string;
  updated_at: string;
}

const MAX_CHUNKS = 4000; // ~ a 1,500-page document; beyond this we truncate and say so

/** Serialises ingestion work so a burst of uploads cannot exhaust CPU/memory. */
class WorkQueue {
  private running = 0;
  private queue: (() => Promise<void>)[] = [];
  private idleWaiters: (() => void)[] = [];
  constructor(private concurrency: number) {}
  push(job: () => Promise<void>) {
    this.queue.push(job);
    this.pump();
  }
  private pump() {
    while (this.running < this.concurrency && this.queue.length) {
      const job = this.queue.shift()!;
      this.running++;
      job()
        .catch((err) => console.error('[ingest] job crashed', err))
        .finally(() => {
          this.running--;
          this.pump();
          if (!this.running && !this.queue.length) this.idleWaiters.splice(0).forEach((r) => r());
        });
    }
  }
  idle(): Promise<void> {
    if (!this.running && !this.queue.length) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }
}

export class DocumentService {
  readonly queue = new WorkQueue(2);

  constructor(
    private db: DB,
    private embedder: Embedder,
    private llm: LLM,
  ) {}

  list(userId: string) {
    const docs = this.db
      .prepare(
        `SELECT d.*, v.version, v.filename, v.size_bytes, v.page_count, v.chunk_count, v.warnings, v.summary, v.mime,
                v.created_at AS version_created_at,
                (SELECT COUNT(*) FROM document_versions x WHERE x.document_id = d.id) AS version_count,
                p.version AS pending_version
           FROM documents d
           LEFT JOIN document_versions v ON v.id = d.current_version_id
           LEFT JOIN document_versions p ON p.id = d.pending_version_id
          WHERE d.user_id = ?
          ORDER BY d.updated_at DESC`,
      )
      .all(userId) as (DocRow & Record<string, unknown>)[];
    return docs.map((d) => this.present(d));
  }

  get(userId: string, documentId: string) {
    const d = this.db
      .prepare(
        `SELECT d.*, v.version, v.filename, v.size_bytes, v.page_count, v.chunk_count, v.warnings, v.summary, v.mime,
                v.created_at AS version_created_at,
                (SELECT COUNT(*) FROM document_versions x WHERE x.document_id = d.id) AS version_count,
                p.version AS pending_version
           FROM documents d
           LEFT JOIN document_versions v ON v.id = d.current_version_id
           LEFT JOIN document_versions p ON p.id = d.pending_version_id
          WHERE d.id = ? AND d.user_id = ?`,
      )
      .get(documentId, userId) as (DocRow & Record<string, unknown>) | undefined;
    if (!d) throw new HttpError(404, 'Document not found', 'not_found');
    const versions = this.db
      .prepare(
        `SELECT version, filename, size_bytes, status, error, page_count, chunk_count, created_at, replaced_at
           FROM document_versions WHERE document_id = ? AND user_id = ? ORDER BY version DESC`,
      )
      .all(documentId, userId);
    return { ...this.present(d), versions };
  }

  private present(d: DocRow & Record<string, unknown>) {
    return {
      id: d.id,
      name: d.name,
      status: d.status,
      error: d.error,
      version: (d.version as number | null) ?? null,
      pendingVersion: (d.pending_version as number | null) ?? null,
      versionCount: d.version_count as number,
      filename: d.filename ?? null,
      mime: d.mime ?? null,
      sizeBytes: d.size_bytes ?? null,
      pageCount: d.page_count ?? null,
      chunkCount: d.chunk_count ?? null,
      warnings: parseJson<IngestWarning[]>(d.warnings as string | null, []),
      brief: parseJson<DocumentBrief | null>(d.summary as string | null, null),
      createdAt: d.created_at,
      updatedAt: d.updated_at,
      versionCreatedAt: d.version_created_at ?? null,
    };
  }

  /**
   * Accept an upload. If `documentId` is given (or a document with the same name
   * exists) the upload becomes a NEW VERSION of that document: the old version
   * stops being searchable immediately, and its text is deleted as soon as the
   * new version is indexed.
   */
  upload(userId: string, file: { originalname: string; buffer: Buffer; size: number }, documentId?: string) {
    const filename = file.originalname.normalize('NFC').replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'untitled';
    let type: string;
    try {
      type = detectType(filename, file.buffer);
    } catch (err) {
      if (err instanceof UnsupportedDocumentError) throw new HttpError(415, err.message, 'unsupported_type');
      throw err;
    }
    if (file.size === 0) throw new HttpError(400, 'The file is empty.', 'empty_file');
    const hash = sha256(file.buffer);
    const name = filename;

    const result = this.db.transaction(() => {
      let doc: DocRow | undefined;
      if (documentId) {
        doc = this.db.prepare('SELECT * FROM documents WHERE id = ? AND user_id = ?').get(documentId, userId) as DocRow | undefined;
        if (!doc) throw new HttpError(404, 'Document not found', 'not_found');
      } else {
        doc = this.db.prepare('SELECT * FROM documents WHERE user_id = ? AND name = ? COLLATE NOCASE').get(userId, name) as DocRow | undefined;
      }

      if (doc?.current_version_id && doc.status === 'ready') {
        const cur = this.db.prepare('SELECT sha256 FROM document_versions WHERE id = ?').get(doc.current_version_id) as { sha256: string };
        if (cur.sha256 === hash) return { documentId: doc.id, versionId: doc.current_version_id, unchanged: true, isNewVersion: false };
      }

      if (!doc) {
        const count = (this.db.prepare('SELECT COUNT(*) AS n FROM documents WHERE user_id = ?').get(userId) as { n: number }).n;
        if (count >= config.maxDocsPerUser) throw new HttpError(400, `You can store up to ${config.maxDocsPerUser} documents.`, 'too_many_documents');
        const id = newId();
        this.db.prepare(`INSERT INTO documents (id, user_id, name, status) VALUES (?, ?, ?, 'processing')`).run(id, userId, name);
        doc = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocRow;
      }

      const next = (this.db.prepare('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM document_versions WHERE document_id = ?').get(doc.id) as { v: number }).v;
      const versionId = newId();
      this.db
        .prepare(
          `INSERT INTO document_versions (id, document_id, user_id, version, filename, mime, size_bytes, sha256, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'processing')`,
        )
        .run(versionId, doc.id, userId, next, filename, SUPPORTED_TYPES[type] ?? 'application/octet-stream', file.size, hash);
      // The previous version is excluded from answers from this moment on.
      this.db
        .prepare(`UPDATE documents SET status = 'processing', error = NULL, pending_version_id = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(versionId, doc.id);
      return { documentId: doc.id, versionId, unchanged: false, isNewVersion: next > 1 };
    })();

    if (!result.unchanged) {
      const buffer = file.buffer;
      this.queue.push(() => this.ingest(userId, result.documentId, result.versionId, filename, buffer));
    }
    return result;
  }

  private async ingest(userId: string, documentId: string, versionId: string, filename: string, buffer: Buffer) {
    try {
      const parsed = await parseDocument(filename, buffer);
      let drafts = chunkPages(parsed.pages);
      const warnings: IngestWarning[] = [...parsed.warnings];
      if (!drafts.length) {
        throw new UnsupportedDocumentError(
          parsed.pageCount
            ? 'No selectable text found. This looks like a scanned PDF; OCR is not supported yet.'
            : 'No text found in this file.',
        );
      }
      if (drafts.length > MAX_CHUNKS) {
        warnings.push({ code: 'truncated', message: `Very large document: only the first ${MAX_CHUNKS} sections were indexed.` });
        drafts = drafts.slice(0, MAX_CHUNKS);
      }
      const fullText = drafts.map((d) => d.content).join('\n');
      warnings.push(...scanForInjection(fullText));

      // Heading context is embedded with the chunk (but not shown) so "section 4.2 notice period" style questions land.
      const vectors = await this.embedder.embedPassages(
        drafts.map((d) => (d.section && !d.content.startsWith(d.section) ? `${d.section}\n${d.content}` : d.content)),
      );

      const committed = this.db.transaction(() => {
        const doc = this.db.prepare('SELECT * FROM documents WHERE id = ? AND user_id = ?').get(documentId, userId) as DocRow | undefined;
        // Deleted meanwhile, or superseded by an even newer upload: discard this work.
        if (!doc || doc.pending_version_id !== versionId) {
          this.db.prepare(`UPDATE document_versions SET status = 'replaced', replaced_at = datetime('now') WHERE id = ?`).run(versionId);
          return false;
        }
        const insert = this.db.prepare(
          `INSERT INTO chunks (user_id, document_id, version_id, ord, page_start, page_end, section, kind, content, embedding)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        drafts.forEach((d, i) =>
          insert.run(userId, documentId, versionId, i, d.pageStart, d.pageEnd, d.section, d.kind, d.content, toBlob(vectors[i]!)),
        );
        // Old versions: delete their text, keep only metadata for the history list.
        const old = this.db
          .prepare(`SELECT id FROM document_versions WHERE document_id = ? AND id != ? AND status = 'ready'`)
          .all(documentId, versionId) as { id: string }[];
        for (const o of old) {
          this.db.prepare('DELETE FROM chunks WHERE version_id = ?').run(o.id);
          this.db.prepare(`UPDATE document_versions SET status = 'replaced', replaced_at = datetime('now'), summary = NULL WHERE id = ?`).run(o.id);
        }
        this.db
          .prepare(`UPDATE document_versions SET status = 'ready', page_count = ?, chunk_count = ?, warnings = ? WHERE id = ?`)
          .run(parsed.pageCount, drafts.length, JSON.stringify(warnings), versionId);
        this.db
          .prepare(
            `UPDATE documents SET status = 'ready', error = NULL, current_version_id = ?, pending_version_id = NULL,
                    updated_at = datetime('now') WHERE id = ?`,
          )
          .run(versionId, documentId);
        return true;
      })();

      if (committed) {
        this.purgeWal();
        void this.generateBrief(userId, versionId, fullText);
      }
    } catch (err) {
      const message =
        err instanceof UnsupportedDocumentError ? err.message : 'Something went wrong while processing this file. Please try again.';
      if (!(err instanceof UnsupportedDocumentError)) console.error('[ingest] failed', (err as Error).message);
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM chunks WHERE version_id = ?').run(versionId);
        this.db.prepare(`UPDATE document_versions SET status = 'failed', error = ? WHERE id = ?`).run(message, versionId);
        this.db
          .prepare(
            `UPDATE documents SET status = 'failed', error = ?, pending_version_id = NULL, updated_at = datetime('now')
              WHERE id = ? AND pending_version_id = ?`,
          )
          .run(message, documentId, versionId);
      })();
    }
  }

  /** A short "what is in this document" brief, so users know what files written by others contain. */
  private async generateBrief(userId: string, versionId: string, fullText: string) {
    if (!this.llm.available) return;
    try {
      const raw = await this.llm.complete(buildBriefPrompt(fullText.slice(0, 9000)), { temperature: 0.2, maxTokens: 500 });
      const brief = parseBrief(raw);
      if (!brief) return;
      this.db
        .prepare(`UPDATE document_versions SET summary = ? WHERE id = ? AND user_id = ? AND status = 'ready'`)
        .run(JSON.stringify(brief), versionId, userId);
    } catch (err) {
      console.warn('[brief] skipped:', (err as Error).message.slice(0, 120));
    }
  }

  /**
   * Hard delete. Removes the document, every version, every chunk and its full-text
   * index entries, and redacts any chat answer that was built from it.
   */
  delete(userId: string, documentId: string) {
    const doc = this.db.prepare('SELECT id, name FROM documents WHERE id = ? AND user_id = ?').get(documentId, userId) as
      | { id: string; name: string }
      | undefined;
    if (!doc) throw new HttpError(404, 'Document not found', 'not_found');
    const redacted = this.db.transaction(() => {
      const info = this.db
        .prepare(
          `UPDATE messages SET content = ?, sources = '[]', warnings = '[]', status = 'redacted'
            WHERE user_id = ? AND id IN (SELECT message_id FROM message_documents WHERE document_id = ? AND user_id = ?)`,
        )
        .run('This answer was removed because a document it was based on was deleted.', userId, documentId, userId);
      this.db.prepare('DELETE FROM message_documents WHERE document_id = ? AND user_id = ?').run(documentId, userId);
      this.db.prepare('DELETE FROM chunks WHERE document_id = ? AND user_id = ?').run(documentId, userId);
      this.db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(documentId, userId);
      return info.changes;
    })();
    this.purgeWal();
    return { deleted: true, redactedAnswers: redacted };
  }

  deleteAccount(userId: string) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM chunks WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM message_documents WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM users WHERE id = ?').run(userId); // cascades to everything else
    })();
    this.purgeWal();
  }

  /** Flush the write-ahead log so deleted pages don't linger in the -wal file. */
  private purgeWal() {
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* in-memory DBs have no WAL */
    }
  }
}
