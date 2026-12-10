export type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'table'; rows: string[][] };

export interface ParsedPage {
  /** 1-based page number, or null for formats without pages (docx, txt, csv). */
  page: number | null;
  blocks: Block[];
}

export interface IngestWarning {
  code: 'possible_prompt_injection' | 'hidden_text' | 'low_text' | 'truncated' | 'parse_warning';
  message: string;
  excerpt?: string;
  page?: number | null;
}

export interface ParsedDocument {
  pages: ParsedPage[];
  pageCount: number | null;
  warnings: IngestWarning[];
}

export const SUPPORTED_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
};

export class UnsupportedDocumentError extends Error {}
