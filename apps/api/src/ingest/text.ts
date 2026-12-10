import mammoth from 'mammoth';
import type { Block, ParsedDocument } from './types.js';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

const clean = (s: string) => decode(s).replace(/\s+/g, ' ').trim();

/** Turn mammoth's semantic HTML into blocks, keeping tables as rows/cells. */
export function htmlToBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  const tokenRe = /<(\/?)(h[1-6]|p|li|table|tr|td|th|br)\b[^>]*>|<[^>]+>|([^<]+)/gi;
  let text = '';
  let inTable = 0;
  let rows: string[][] = [];
  let row: string[] | null = null;
  let cell: string | null = null;
  let heading = false;

  const flushText = () => {
    const t = clean(text);
    text = '';
    if (!t) return;
    if (cell !== null) return; // cell text handled separately
    blocks.push(heading ? { kind: 'heading', text: t } : { kind: 'paragraph', text: t });
  };

  for (const m of html.matchAll(tokenRe)) {
    const [, close, tagRaw, chunk] = m;
    if (chunk !== undefined) {
      if (cell !== null) cell += chunk;
      else text += chunk;
      continue;
    }
    if (!tagRaw) continue; // inline tag (strong, a, em...)
    const tag = tagRaw.toLowerCase();
    if (tag === 'br') {
      if (cell !== null) cell += ' ';
      else text += ' ';
    } else if (tag === 'table') {
      if (!close) {
        flushText();
        inTable++;
        if (inTable === 1) rows = [];
      } else {
        inTable--;
        if (inTable === 0 && rows.length) {
          blocks.push(rows.length >= 2 ? { kind: 'table', rows } : { kind: 'paragraph', text: rows[0]!.join(' ') });
          rows = [];
        }
      }
    } else if (tag === 'tr' && inTable === 1) {
      if (!close) row = [];
      else if (row) {
        if (row.some((c) => c)) rows.push(row);
        row = null;
      }
    } else if ((tag === 'td' || tag === 'th') && inTable >= 1) {
      if (!close) cell = cell ?? '';
      else if (cell !== null) {
        if (inTable === 1) row?.push(clean(cell));
        cell = inTable === 1 ? null : cell;
      }
    } else if (cell === null) {
      // block-level tags outside tables
      if (!close) {
        flushText();
        heading = tag.startsWith('h');
        if (tag === 'li') text = '• ';
      } else {
        flushText();
        heading = false;
      }
    } else if (cell !== null) {
      cell += ' ';
    }
  }
  flushText();
  return blocks;
}

export async function parseDocx(buf: Buffer): Promise<ParsedDocument> {
  const { value } = await mammoth.convertToHtml({ buffer: buf });
  return { pages: [{ page: null, blocks: htmlToBlocks(value) }], pageCount: null, warnings: [] };
}

/** Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, newlines in quotes). */
export function parseCsvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field.trim());
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some((f) => f)) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field.trim());
  if (row.some((f) => f)) rows.push(row);
  return rows;
}

export function parseCsv(buf: Buffer): ParsedDocument {
  const rows = parseCsvRows(buf.toString('utf8').replace(/^\uFEFF/, ''));
  return { pages: [{ page: null, blocks: rows.length ? [{ kind: 'table', rows }] : [] }], pageCount: null, warnings: [] };
}

/** Plain text and Markdown: headings, paragraphs and pipe tables. */
export function parsePlainText(buf: Buffer): ParsedDocument {
  const lines = buf.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[][] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ kind: 'paragraph', text: para.join(' ').replace(/\s+/g, ' ').trim() });
    para = [];
  };
  const flushTable = () => {
    if (table.length >= 2) blocks.push({ kind: 'table', rows: table });
    else if (table.length === 1) blocks.push({ kind: 'paragraph', text: table[0]!.join(' ') });
    table = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\|.*\|$/.test(line)) {
      flushPara();
      if (/^\|[\s:|-]+\|$/.test(line)) continue; // markdown separator row
      table.push(line.slice(1, -1).split('|').map((c) => c.trim()));
      continue;
    }
    flushTable();
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      flushPara();
      blocks.push({ kind: 'heading', text: h[1]!.trim() });
    } else if (!line) {
      flushPara();
    } else if (/^([-*•]|\d+[.)])\s+/.test(line)) {
      flushPara();
      para.push(line);
      flushPara();
    } else {
      para.push(line);
    }
  }
  flushTable();
  flushPara();
  return { pages: [{ page: null, blocks }], pageCount: null, warnings: [] };
}
