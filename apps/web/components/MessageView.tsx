'use client';

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Message, Source } from '@/lib/api';
import { IconAlert, IconFile, Spinner } from './icons';

const withCitationLinks = (s: string) => s.replace(/\[(\d{1,2})\]/g, '[[$1]](#cite-$1)');

export function MessageView({
  message,
  streaming,
  stage,
  onCite,
}: {
  message: Message;
  streaming?: boolean;
  stage?: string | null;
  onCite: (message: Message, n: number) => void;
}) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-brand-600 px-4 py-2.5 text-white shadow-sm">{message.content}</div>
      </div>
    );
  }

  const sourceByN = new Map(message.sources.map((s) => [s.n, s]));
  const status = message.status;
  const anyOutdated = message.sources.some((s) => s.outdated);

  return (
    <div className="flex gap-3">
      <div className="mt-1 hidden h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-600 sm:grid">
        <IconFile className="h-3.5 w-3.5" />
      </div>
      <div className="min-w-0 flex-1">
        {status === 'no_answer' && <Banner tone="slate" title="Not found in your documents" />}
        {status === 'redacted' && <Banner tone="slate" title="Answer removed" />}
        {status === 'error' && <Banner tone="red" title="Something went wrong" />}
        {status === 'extractive' && <Banner tone="slate" title="Relevant passages (no AI summary)" />}
        <div
          className={`rounded-2xl rounded-tl-md border bg-white px-4 py-3 shadow-sm ${
            status === 'unverified' ? 'border-amber-300' : 'border-slate-200'
          } ${status === 'redacted' ? 'italic text-slate-500' : ''}`}
        >
          {streaming && !message.content ? (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Spinner /> {stage === 'generating' ? 'Writing an answer from your documents…' : 'Searching your documents…'}
            </div>
          ) : (
            <div className={`prose-answer text-[15px] text-slate-800 ${streaming ? 'caret' : ''}`}>
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: ({ href, children }) => {
                    const m = /^#cite-(\d+)$/.exec(href ?? '');
                    if (!m) return <span>{children}</span>; // never render external links from model output
                    const n = Number(m[1]);
                    const src = sourceByN.get(n);
                    if (streaming || !src) return <sup className="mx-0.5 text-xs text-slate-400">[{n}]</sup>;
                    return (
                      <button
                        type="button"
                        onClick={() => onCite(message, n)}
                        title={`${src.documentName}${src.page ? `, page ${src.page}` : ''}`}
                        className={`mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1 align-text-top text-[11px] font-semibold transition ${
                          src.outdated ? 'bg-amber-100 text-amber-800 hover:bg-amber-200' : 'bg-brand-50 text-brand-700 hover:bg-brand-100'
                        }`}
                      >
                        {n}
                      </button>
                    );
                  },
                }}
              >
                {withCitationLinks(message.content)}
              </ReactMarkdown>
            </div>
          )}

          {message.warnings.length > 0 && (
            <div className="mt-3 space-y-1.5 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {message.warnings.map((w, i) => (
                <p key={i} className="flex gap-2">
                  <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  {w.message}
                </p>
              ))}
            </div>
          )}

          {message.sources.length > 0 && (
            <div className="mt-3 border-t border-slate-100 pt-3">
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-400">Sources</p>
              <div className="flex flex-wrap gap-2">
                {message.sources.map((s) => (
                  <SourceChip key={s.n} source={s} onClick={() => onCite(message, s.n)} />
                ))}
              </div>
              {anyOutdated && (
                <p className="mt-2 text-xs text-amber-700">A newer version of a cited document has been uploaded since this answer. Ask again for an up-to-date answer.</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SourceChip({ source, onClick }: { source: Source; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex max-w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
        source.outdated ? 'border-amber-200 bg-amber-50 hover:border-amber-300' : 'border-slate-200 bg-slate-50 hover:border-brand-300 hover:bg-brand-50'
      }`}
    >
      <span className="grid h-4 min-w-4 place-items-center rounded bg-white px-1 font-semibold text-brand-700 ring-1 ring-slate-200">{source.n}</span>
      <span className="truncate font-medium text-slate-700">{source.documentName}</span>
      <span className="shrink-0 text-slate-500">
        {source.page ? `p. ${source.page}` : source.section ? source.section.slice(0, 24) : ''}
        {source.outdated ? ` · v${source.version} (outdated)` : ''}
      </span>
    </button>
  );
}

function Banner({ tone, title }: { tone: 'slate' | 'red'; title: string }) {
  return (
    <p className={`mb-1.5 text-xs font-medium uppercase tracking-wide ${tone === 'red' ? 'text-red-600' : 'text-slate-400'}`}>{title}</p>
  );
}
