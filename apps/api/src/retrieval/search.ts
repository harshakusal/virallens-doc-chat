import type { DB } from '../db/index.js';
import { dot, fromBlob, type Embedder } from './embeddings.js';

export interface RetrievedChunk {
  chunkId: number;
  documentId: string;
  documentName: string;
  versionId: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  content: string;
  similarity: number; // cosine similarity of the query to this chunk
  keywordRank: number | null; // 1-based BM25 rank if matched lexically
  score: number; // fused score
}

interface ChunkRow {
  id: number;
  document_id: string;
  version_id: string;
  page_start: number | null;
  page_end: number | null;
  section: string | null;
  content: string;
  embedding: Buffer;
  name: string;
  version: number;
}

const STOPWORDS = new Set(
  'a an and are as at be but by can do does for from has have how i if in into is it its me my of on or our should so than that the their them then there these they this to was we what when where which who why will with you your about'.split(' '),
);

/** Turn free text into a safe FTS5 query: quoted terms OR-ed together. */
export function toFtsQuery(q: string): string | null {
  const terms = (q.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.\-]*/gu) ?? [])
    .map((t) => t.replace(/[.\-]+$/, ''))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
  const unique = [...new Set(terms)].slice(0, 24);
  if (!unique.length) return null;
  return unique.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}

/**
 * Hybrid retrieval scoped to ONE user and only the CURRENT, READY version of
 * each document. The user_id and current_version_id conditions live in the SQL
 * itself, not in post-filtering, so a bug elsewhere cannot leak another
 * user's text or an outdated version into a prompt.
 */
export class Retriever {
  constructor(
    private db: DB,
    private embedder: Embedder,
  ) {}

  private eligibleSql(documentIds?: string[]): { where: string; params: unknown[] } {
    let where = `c.user_id = ? AND d.user_id = ? AND d.status = 'ready' AND c.version_id = d.current_version_id`;
    const params: unknown[] = [];
    if (documentIds?.length) {
      where += ` AND d.id IN (${documentIds.map(() => '?').join(',')})`;
      params.push(...documentIds);
    }
    return { where, params };
  }

  async search(userId: string, query: string, opts: { topK?: number; documentIds?: string[] } = {}): Promise<RetrievedChunk[]> {
    const topK = opts.topK ?? 6;
    const { where, params } = this.eligibleSql(opts.documentIds);

    // 1) Dense: cosine similarity over the user's eligible chunks.
    const rows = this.db
      .prepare(
        `SELECT c.id, c.document_id, c.version_id, c.page_start, c.page_end, c.section, c.content, c.embedding,
                d.name, v.version
           FROM chunks c
           JOIN documents d ON d.id = c.document_id
           JOIN document_versions v ON v.id = c.version_id
          WHERE ${where}`,
      )
      .all(userId, userId, ...params) as ChunkRow[];
    if (!rows.length) return [];

    const qv = await this.embedder.embedQuery(query);
    const byId = new Map<number, ChunkRow>();
    const dense = rows
      .map((r) => {
        byId.set(r.id, r);
        return { id: r.id, sim: dot(qv, fromBlob(r.embedding)) };
      })
      .sort((a, b) => b.sim - a.sim);
    const simById = new Map(dense.map((d) => [d.id, d.sim]));

    // 2) Sparse: BM25 over FTS5. Catches exact identifiers, numbers, clause names and
    //    table cells that embeddings blur together.
    const fts = toFtsQuery(query);
    let sparse: { id: number }[] = [];
    if (fts) {
      try {
        sparse = this.db
          .prepare(
            `SELECT c.id FROM chunks_fts f
               JOIN chunks c ON c.id = f.rowid
               JOIN documents d ON d.id = c.document_id
              WHERE chunks_fts MATCH ? AND ${where}
              ORDER BY bm25(chunks_fts) LIMIT 30`,
          )
          .all(fts, userId, userId, ...params) as { id: number }[];
      } catch {
        sparse = [];
      }
    }

    // 3) Reciprocal rank fusion.
    const K = 60;
    const fused = new Map<number, number>();
    dense.slice(0, 30).forEach((d, i) => fused.set(d.id, (fused.get(d.id) ?? 0) + 1 / (K + i + 1)));
    const kwRank = new Map<number, number>();
    sparse.forEach((s, i) => {
      kwRank.set(s.id, i + 1);
      fused.set(s.id, (fused.get(s.id) ?? 0) + 1 / (K + i + 1));
    });

    return [...fused.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topK)
      .map(([id, score]) => {
        const r = byId.get(id)!;
        return {
          chunkId: id,
          documentId: r.document_id,
          documentName: r.name,
          versionId: r.version_id,
          version: r.version,
          pageStart: r.page_start,
          pageEnd: r.page_end,
          section: r.section,
          content: r.content,
          similarity: simById.get(id) ?? 0,
          keywordRank: kwRank.get(id) ?? null,
          score,
        };
      });
  }
}
