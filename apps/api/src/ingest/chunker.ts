import type { Block, ParsedPage } from './types.js';

export interface ChunkDraft {
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  section: string | null;
  kind: 'text' | 'table';
}

export interface ChunkOptions {
  targetChars: number;
  maxChars: number;
  overlapChars: number;
}

const DEFAULTS: ChunkOptions = { targetChars: 1100, maxChars: 1600, overlapChars: 180 };

export const formatRow = (cells: string[]): string => `| ${cells.map((c) => c.replace(/\|/g, '/')).join(' | ')} |`;

function splitSentences(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?]+(?:[.!?]+["')\]]*\s*|$)/g) ?? [text];
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + s).length > max && cur) {
      out.push(cur.trim());
      cur = '';
    }
    if (s.length > max) {
      for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max).trim());
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const tail = (text: string, n: number): string => {
  if (text.length <= n) return text;
  const cut = text.slice(-n);
  const sp = cut.indexOf(' ');
  return sp > 0 ? cut.slice(sp + 1) : cut;
};

/**
 * Structure-aware chunking:
 *  - chunks never cross a page, so every citation points at one exact page;
 *  - each chunk remembers the nearest heading (used for display + embedding context);
 *  - tables are split by rows and every piece repeats the header row, so a row
 *    retrieved on its own still says what its columns mean;
 *  - a table that continues onto the next page inherits the previous header.
 */
export function chunkPages(pages: ParsedPage[], opts: Partial<ChunkOptions> = {}): ChunkDraft[] {
  const o = { ...DEFAULTS, ...opts };
  const chunks: ChunkDraft[] = [];
  let section: string | null = null;
  let lastTableHeader: string[] | null = null;

  for (const { page, blocks } of pages) {
    let buf = '';
    let hasNew = false; // false while buf holds only overlap carried from the previous chunk
    const flush = (keepOverlap: boolean) => {
      const content = buf.trim();
      if (content && hasNew) chunks.push({ content, pageStart: page, pageEnd: page, section, kind: 'text' });
      buf = keepOverlap && content && hasNew ? `… ${tail(content, o.overlapChars)}\n` : '';
      hasNew = false;
    };
    const append = (text: string) => {
      if (hasNew && buf.length + text.length > o.targetChars) flush(true);
      buf += `${text}\n`;
      hasNew = true;
    };

    blocks.forEach((block: Block, idx) => {
      if (block.kind === 'heading') {
        flush(false);
        section = block.text.slice(0, 120);
        append(block.text);
        return;
      }
      if (block.kind === 'paragraph') {
        lastTableHeader = null;
        for (const piece of splitSentences(block.text, o.maxChars - o.overlapChars)) append(piece);
        return;
      }

      // Table
      let rows = block.rows;
      let header = rows[0]!;
      const continuesPrevious =
        idx === 0 &&
        lastTableHeader !== null &&
        lastTableHeader.length === header.length &&
        header.join('|') !== lastTableHeader.join('|');
      if (continuesPrevious) header = lastTableHeader!;
      else rows = rows.slice(1);
      lastTableHeader = header;

      const headerLine = formatRow(header);
      const rendered = rows.map(formatRow);
      const whole = [headerLine, ...rendered].join('\n');
      if (buf.length + whole.length <= o.maxChars) {
        append(whole);
        return;
      }
      flush(false);
      let group: string[] = [];
      let size = headerLine.length;
      const emit = () => {
        if (!group.length) return;
        chunks.push({ content: [headerLine, ...group].join('\n'), pageStart: page, pageEnd: page, section, kind: 'table' });
        group = [];
        size = headerLine.length;
      };
      for (const r of rendered) {
        const line = r.length > o.maxChars ? r.slice(0, o.maxChars) : r;
        if (size + line.length > o.targetChars && group.length) emit();
        group.push(line);
        size += line.length + 1;
      }
      emit();
    });
    flush(false);
  }

  // Drop overlap-only fragments and tiny noise.
  return chunks.filter((c) => c.content.trim().length >= 20 || c.kind === 'table');
}
