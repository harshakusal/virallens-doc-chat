import type { Block, IngestWarning, ParsedDocument, ParsedPage } from './types.js';
import { UnsupportedDocumentError } from './types.js';

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  size: number;
}

interface Line {
  y: number;
  size: number;
  cells: string[];
  text: string;
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

/**
 * Rebuild visual lines from positioned text runs. Large horizontal gaps become
 * cell boundaries, which is what lets us keep table rows intact instead of
 * flattening "Plan | Price | Limit" into an unreadable word soup.
 */
export function itemsToLines(items: Item[]): Line[] {
  const sorted = items
    .filter((i) => i.str.trim().length > 0)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Item[][] = [];
  for (const it of sorted) {
    const row = rows[rows.length - 1];
    const ref = row?.[0];
    if (row && ref && Math.abs(ref.y - it.y) <= Math.max(2, Math.min(ref.size, it.size) * 0.45)) {
      row.push(it);
    } else {
      rows.push([it]);
    }
  }

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const cells: string[] = [];
    let current = '';
    let prevEnd: number | null = null;
    for (const it of row) {
      const size = it.size || 10;
      if (prevEnd !== null) {
        const gap = it.x - prevEnd;
        if (gap > size * 1.3) {
          cells.push(current.trim());
          current = '';
        } else if (gap > size * 0.12 && !current.endsWith(' ') && !it.str.startsWith(' ')) {
          current += ' ';
        }
      }
      current += it.str;
      prevEnd = it.x + it.w;
    }
    if (current.trim()) cells.push(current.trim());
    return {
      y: row[0]!.y,
      size: median(row.map((r) => r.size)),
      cells,
      text: cells.join(' '),
    };
  });
}

/** Group lines into headings, paragraphs and tables. */
export function linesToBlocks(lines: Line[], bodySize: number): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[][] = [];
  let prevY: number | null = null;
  let prevSize = bodySize;

  const flushPara = () => {
    if (para.length) {
      let text = '';
      for (const l of para) {
        if (text.endsWith('-') && /^[a-z]/.test(l)) text = text.slice(0, -1) + l;
        else text = text ? `${text} ${l}` : l;
      }
      blocks.push({ kind: 'paragraph', text: text.trim() });
      para = [];
    }
  };
  const flushTable = () => {
    if (table.length >= 2) blocks.push({ kind: 'table', rows: table });
    else if (table.length === 1) para.push(table[0]!.join(' '));
    table = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const next = lines[i + 1];
    const gap = prevY === null ? 0 : prevY - line.y;
    const isTableRow =
      line.cells.length >= 3 ||
      (line.cells.length === 2 &&
        ((next?.cells.length ?? 0) >= 2 || table.length > 0) &&
        line.text.length < 160);

    if (isTableRow) {
      flushPara();
      table.push(line.cells);
    } else {
      flushTable();
      const isHeading =
        line.text.length < 90 &&
        !/[.:;,]$/.test(line.text) &&
        (line.size > bodySize * 1.15 || /^(\d+(\.\d+)*\.?|[IVX]+\.|Section|Chapter|Article)\s+\S/.test(line.text)) &&
        /[A-Za-z]/.test(line.text);
      if (isHeading) {
        flushPara();
        blocks.push({ kind: 'heading', text: line.text });
      } else {
        if (para.length && (gap > Math.max(line.size, prevSize) * 1.8 || Math.abs(line.size - prevSize) > 1.5)) {
          flushPara();
        }
        para.push(line.text);
      }
    }
    prevY = line.y;
    prevSize = line.size;
  }
  flushTable();
  flushPara();
  return blocks;
}

const normaliseForRepeat = (s: string) => s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

export async function parsePdf(buf: Buffer): Promise<ParsedDocument> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
      data: new Uint8Array(buf),
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    const msg = (err as Error).message ?? '';
    if (/password/i.test(msg)) throw new UnsupportedDocumentError('This PDF is password-protected. Remove the password and upload it again.');
    throw new UnsupportedDocumentError('This file could not be read as a PDF. It may be corrupted.');
  }

  const warnings: IngestWarning[] = [];
  const pageLines: Line[][] = [];
  let hiddenChars = 0;
  let hiddenSample = '';
  let hiddenPage: number | null = null;

  const numPages = doc.numPages;
  for (let p = 1; p <= numPages; p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items: Item[] = [];
    for (const raw of content.items) {
      if (!('str' in raw)) continue;
      const [a, b, , d, x, y] = raw.transform as number[];
      const size = Math.hypot(a ?? 0, b ?? 0) || Math.abs(d ?? 0) || raw.height || 10;
      const offPage = (x ?? 0) < -5 || (x ?? 0) > viewport.width + 5 || (y ?? 0) < -5 || (y ?? 0) > viewport.height + 5;
      if (raw.str.trim() && (size < 2.5 || offPage)) {
        // Text a human reader cannot see. Still indexed (it IS in the file), but flagged.
        hiddenChars += raw.str.length;
        if (hiddenSample.length < 160) hiddenSample += `${raw.str} `;
        hiddenPage ??= p;
      }
      items.push({ str: raw.str, x: x ?? 0, y: y ?? 0, w: raw.width, size });
    }
    pageLines.push(itemsToLines(items));
    page.cleanup();
  }
  await task.destroy();

  // Drop running headers/footers (page numbers, confidentiality banners) that repeat on most pages.
  if (pageLines.length >= 3) {
    const counts = new Map<string, number>();
    for (const lines of pageLines) {
      const edge = new Set([...lines.slice(0, 2), ...lines.slice(-2)].map((l) => normaliseForRepeat(l.text)));
      for (const k of edge) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const threshold = Math.ceil(pageLines.length * 0.6);
    for (let i = 0; i < pageLines.length; i++) {
      const lines = pageLines[i]!;
      pageLines[i] = lines.filter((l, idx) => {
        const atEdge = idx < 2 || idx >= lines.length - 2;
        return !(atEdge && (counts.get(normaliseForRepeat(l.text)) ?? 0) >= threshold);
      });
    }
  }

  const bodySize = median(pageLines.flat().map((l) => l.size)) || 10;
  const pages: ParsedPage[] = pageLines.map((lines, i) => ({ page: i + 1, blocks: linesToBlocks(lines, bodySize) }));

  if (hiddenChars > 20) {
    warnings.push({
      code: 'hidden_text',
      message: `This PDF contains ${hiddenChars} characters of text that is invisible or off-page when viewed. It is searchable, but you may not see it when reading the file.`,
      excerpt: hiddenSample.trim().slice(0, 160),
      page: hiddenPage,
    });
  }

  const emptyPages = pages.filter((p) => p.blocks.length === 0).length;
  if (emptyPages > 0 && emptyPages < pages.length) {
    warnings.push({
      code: 'low_text',
      message: `${emptyPages} of ${pages.length} pages have no selectable text (probably scanned images). Those pages can't be searched.`,
    });
  }

  return { pages, pageCount: numPages, warnings };
}
