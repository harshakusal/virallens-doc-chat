import { config } from '../config.js';
import type { DB } from '../db/index.js';
import { HttpError, newId, parseJson } from '../lib/util.js';
import type { RetrievedChunk, Retriever } from '../retrieval/search.js';
import type { ChatMessage, LLM } from './llm.js';
import { buildAnswerPrompt, buildCondensePrompt, NO_ANSWER } from './prompt.js';
import { verifyAnswer, type AnswerStatus, type AnswerWarning } from './verify.js';

export interface StoredSource {
  n: number;
  chunkId: number;
  documentId: string;
  versionId: string;
  documentName: string;
  version: number;
  page: number | null;
  section: string | null;
  excerpt: string;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  status: AnswerStatus;
  sources: string;
  warnings: string;
  created_at: string;
}

export interface AskEvents {
  onToken?: (t: string) => void;
  onStage?: (stage: 'searching' | 'generating') => void;
  signal?: AbortSignal;
}

export class ChatService {
  constructor(
    private db: DB,
    private retriever: Retriever,
    private llm: LLM,
  ) {}

  listConversations(userId: string) {
    return this.db
      .prepare('SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200')
      .all(userId);
  }

  createConversation(userId: string, title = 'New chat') {
    const id = newId();
    this.db.prepare('INSERT INTO conversations (id, user_id, title) VALUES (?, ?, ?)').run(id, userId, title);
    return { id, title };
  }

  private assertConversation(userId: string, conversationId: string) {
    const c = this.db.prepare('SELECT id, title FROM conversations WHERE id = ? AND user_id = ?').get(conversationId, userId) as
      | { id: string; title: string }
      | undefined;
    if (!c) throw new HttpError(404, 'Conversation not found', 'not_found');
    return c;
  }

  getConversation(userId: string, conversationId: string) {
    const c = this.assertConversation(userId, conversationId);
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at, rowid')
      .all(conversationId, userId) as MessageRow[];
    return { ...c, messages: this.presentMessages(userId, rows) };
  }

  renameConversation(userId: string, conversationId: string, title: string) {
    this.assertConversation(userId, conversationId);
    this.db.prepare('UPDATE conversations SET title = ? WHERE id = ? AND user_id = ?').run(title.slice(0, 120), conversationId, userId);
  }

  deleteConversation(userId: string, conversationId: string) {
    this.assertConversation(userId, conversationId);
    this.db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(conversationId, userId);
  }

  /** Mark sources whose document has since been replaced by a newer version. */
  private presentMessages(userId: string, rows: MessageRow[]) {
    const current = new Map<string, string | null>();
    const lookup = this.db.prepare('SELECT current_version_id FROM documents WHERE id = ? AND user_id = ?');
    return rows.map((m) => {
      const sources = parseJson<StoredSource[]>(m.sources, []).map((s) => {
        if (!current.has(s.documentId)) {
          const r = lookup.get(s.documentId, userId) as { current_version_id: string | null } | undefined;
          current.set(s.documentId, r?.current_version_id ?? null);
        }
        return { ...s, outdated: current.get(s.documentId) !== s.versionId };
      });
      return {
        id: m.id,
        role: m.role,
        content: m.content,
        status: m.status,
        sources,
        warnings: parseJson<AnswerWarning[]>(m.warnings, []),
        createdAt: m.created_at,
      };
    });
  }

  private saveMessage(
    userId: string,
    conversationId: string,
    role: 'user' | 'assistant',
    content: string,
    status: AnswerStatus = 'ok',
    sources: StoredSource[] = [],
    warnings: AnswerWarning[] = [],
  ) {
    const id = newId();
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages (id, conversation_id, user_id, role, content, status, sources, warnings, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%d %H:%M:%f', 'now'))`,
        )
        .run(id, conversationId, userId, role, content, status, JSON.stringify(sources), JSON.stringify(warnings));
      const link = this.db.prepare('INSERT OR IGNORE INTO message_documents (message_id, document_id, user_id) VALUES (?, ?, ?)');
      for (const docId of new Set(sources.map((s) => s.documentId))) link.run(id, docId, userId);
      this.db.prepare(`UPDATE conversations SET updated_at = datetime('now') WHERE id = ?`).run(conversationId);
    })();
    return id;
  }

  /**
   * Relevance gate. Absolute floor (calibrated for bge-small: relevant passages score
   * ~0.65-0.85, unrelated ones ~0.30-0.54) plus a relative cut so weak passages
   * don't dilute the prompt when a strong one exists. Exact keyword hits get a
   * little slack because embeddings blur identifiers and numbers.
   */
  private gate(chunks: RetrievedChunk[]): RetrievedChunk[] {
    const min = config.retrieval.minSimilarity;
    const passes = (c: RetrievedChunk) =>
      c.similarity >= min || (c.keywordRank !== null && c.keywordRank <= 3 && c.similarity >= min - 0.08);
    const kept = chunks.filter(passes);
    const best = Math.max(0, ...kept.map((c) => c.similarity));
    return kept.filter((c) => c.similarity >= best - 0.2 || (c.keywordRank !== null && c.keywordRank <= 2));
  }

  async ask(userId: string, conversationId: string, question: string, documentIds: string[] | undefined, ev: AskEvents = {}) {
    const convo = this.assertConversation(userId, conversationId);
    const historyRows = this.db
      .prepare(
        `SELECT role, content FROM messages WHERE conversation_id = ? AND user_id = ? AND status NOT IN ('redacted','error')
          ORDER BY created_at, rowid`,
      )
      .all(conversationId, userId) as ChatMessage[];
    const userMessageId = this.saveMessage(userId, conversationId, 'user', question);
    if (convo.title === 'New chat') {
      this.db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(question.replace(/\s+/g, ' ').slice(0, 70), conversationId);
    }

    const finish = (content: string, status: AnswerStatus, sources: StoredSource[] = [], warnings: AnswerWarning[] = []) => {
      const id = this.saveMessage(userId, conversationId, 'assistant', content, status, sources, warnings);
      const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow;
      return { userMessageId, message: this.presentMessages(userId, [row])[0]! };
    };

    const ready = this.db.prepare(`SELECT COUNT(*) AS n FROM documents WHERE user_id = ? AND status = 'ready'`).get(userId) as { n: number };
    if (!ready.n) {
      return finish('You have no processed documents yet. Upload a PDF, Word, text, Markdown or CSV file and ask again.', 'no_documents');
    }

    ev.onStage?.('searching');
    let searchQuery = question;
    if (historyRows.length && this.llm.available) {
      try {
        const rewritten = (await this.llm.complete(buildCondensePrompt(question, historyRows), { maxTokens: 120, temperature: 0, signal: ev.signal })).trim();
        if (rewritten && rewritten.length < 400) searchQuery = rewritten;
      } catch {
        /* fall back to the raw question */
      }
    }

    const retrieved = await this.retriever.search(userId, searchQuery, { topK: config.retrieval.topK, documentIds });
    const relevant = this.gate(retrieved);
    if (!relevant.length) {
      // Nothing close enough: refuse without calling the model at all.
      return finish(`${NO_ANSWER} Try rephrasing, or check that the right document is uploaded and selected.`, 'no_answer');
    }

    const toStored = (c: RetrievedChunk, n: number): StoredSource => ({
      n,
      chunkId: c.chunkId,
      documentId: c.documentId,
      versionId: c.versionId,
      documentName: c.documentName,
      version: c.version,
      page: c.pageStart,
      section: c.section,
      excerpt: c.content,
    });

    if (!this.llm.available) {
      // Extractive fallback when no model is configured: show the best passages, cited.
      const top = relevant.slice(0, 3);
      const body = top.map((c, i) => `> ${c.content.slice(0, 400).replace(/\n/g, '\n> ')}${c.content.length > 400 ? '…' : ''} [${i + 1}]`).join('\n\n');
      return finish(`No language model is configured, so here are the most relevant passages:\n\n${body}`, 'extractive', top.map((c, i) => toStored(c, i + 1)));
    }

    ev.onStage?.('generating');
    let raw: string;
    try {
      raw = await this.llm.complete(buildAnswerPrompt(question, relevant, historyRows), { onToken: ev.onToken, signal: ev.signal });
    } catch (err) {
      console.error('[chat] llm failed:', (err as Error).message.slice(0, 200));
      return finish('The answer service is unavailable right now. Please try again in a moment.', 'error');
    }
    if (!raw.trim()) return finish('The model returned an empty answer. Please try again.', 'error');

    const verified = verifyAnswer(raw, relevant);
    const sources = verified.citedIds.map((n) => toStored(relevant[n - 1]!, n));
    return finish(verified.content, verified.status, sources, verified.warnings);
  }
}
