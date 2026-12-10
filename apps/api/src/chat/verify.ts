import type { RetrievedChunk } from '../retrieval/search.js';
import { NO_ANSWER } from './prompt.js';

export type AnswerStatus = 'ok' | 'no_answer' | 'unverified' | 'extractive' | 'no_documents' | 'error' | 'redacted';

export interface AnswerWarning {
  code: 'uncited' | 'unverified_numbers' | 'invalid_citations';
  message: string;
}

export interface VerifiedAnswer {
  content: string;
  status: AnswerStatus;
  citedIds: number[]; // 1-based source ids that the answer actually cites
  warnings: AnswerWarning[];
}

const normaliseNum = (s: string) => s.replace(/,/g, '').replace(/%$/, '').replace(/\.0+$/, '');

export const isNoAnswer = (text: string) =>
  text.trim().replace(/[’`]/g, "'").toLowerCase().startsWith(NO_ANSWER.toLowerCase().slice(0, 30));

/** Pull numeric facts out of text: 1,250 / 12.5% / 2024 / 45 (single digits are ignored as too ambiguous). */
export function extractNumbers(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<![\w.\-])\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|(?<![\w.\-])\d+(?:\.\d+)?%?/g)) {
    const raw = m[0];
    const n = normaliseNum(raw);
    if (!raw.includes('%') && !raw.includes('.') && n.length < 2) continue;
    out.add(n);
  }
  return [...out];
}

/**
 * Post-generation checks. The model is told to cite, but we don't trust it:
 *  - citations to sources that don't exist are stripped;
 *  - an answer with no valid citation is marked "unverified";
 *  - every number in the answer must appear in the cited sources, otherwise the
 *    user is warned. (A wrong figure is the most damaging kind of wrong answer.)
 */
export function verifyAnswer(raw: string, sources: RetrievedChunk[]): VerifiedAnswer {
  const warnings: AnswerWarning[] = [];
  let invalid = 0;
  const cited = new Set<number>();
  let content = raw.replace(/\[(\d{1,2})\]/g, (_m, d: string) => {
    const n = Number(d);
    if (n >= 1 && n <= sources.length) {
      cited.add(n);
      return `[${n}]`;
    }
    invalid++;
    return '';
  });
  content = content.replace(/[ \t]+\n/g, '\n').trim();

  if (invalid) warnings.push({ code: 'invalid_citations', message: `Removed ${invalid} citation(s) that did not match any source.` });

  if (isNoAnswer(content)) {
    return { content, status: 'no_answer', citedIds: [...cited].sort((a, b) => a - b), warnings };
  }

  if (!cited.size) {
    warnings.push({
      code: 'uncited',
      message: 'This answer is not linked to any passage in your documents. Treat it with caution.',
    });
    return { content, status: 'unverified', citedIds: [], warnings };
  }

  const citedText = [...cited].map((i) => sources[i - 1]!.content).join('\n');
  const sourceNums = new Set(extractNumbers(citedText));
  const answerNums = extractNumbers(content.replace(/\[\d+\]/g, ''));
  const missing = answerNums.filter((n) => !sourceNums.has(n));
  if (missing.length) {
    warnings.push({
      code: 'unverified_numbers',
      message: `Couldn't find ${missing.slice(0, 5).join(', ')} in the cited passages. Check ${missing.length > 1 ? 'these figures' : 'this figure'} against the source before relying on it.`,
    });
  }

  return {
    content,
    status: missing.length ? 'unverified' : 'ok',
    citedIds: [...cited].sort((a, b) => a - b),
    warnings,
  };
}
