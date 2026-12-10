import { parsePdf } from './pdf.js';
import { parseCsv, parseDocx, parsePlainText } from './text.js';
import type { ParsedDocument } from './types.js';
import { SUPPORTED_TYPES, UnsupportedDocumentError } from './types.js';

export function detectType(filename: string, buf: Buffer): keyof typeof SUPPORTED_TYPES {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  // Trust magic bytes over the extension for binary formats.
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf[0] === 0x50 && buf[1] === 0x4b && ext === 'docx') return 'docx';
  if (ext === 'pdf' || ext === 'docx') {
    throw new UnsupportedDocumentError(`This file has a .${ext} extension but its contents are not a valid ${ext.toUpperCase()}.`);
  }
  if (ext in SUPPORTED_TYPES) {
    // Reject binaries renamed to .txt etc.
    const sample = buf.subarray(0, 4096);
    if (sample.includes(0)) throw new UnsupportedDocumentError('This file looks binary, not text.');
    return ext as keyof typeof SUPPORTED_TYPES;
  }
  throw new UnsupportedDocumentError(
    `Unsupported file type ".${ext}". Supported: PDF, DOCX, TXT, Markdown and CSV.`,
  );
}

export async function parseDocument(filename: string, buf: Buffer): Promise<ParsedDocument> {
  const type = detectType(filename, buf);
  switch (type) {
    case 'pdf':
      return parsePdf(buf);
    case 'docx':
      return parseDocx(buf);
    case 'csv':
      return parseCsv(buf);
    default:
      return parsePlainText(buf);
  }
}
