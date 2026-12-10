'use client';

import { useRef } from 'react';
import type { DocumentItem, Message } from '@/lib/api';
import { formatBytes } from '@/lib/api';
import { ACCEPT } from './DocumentList';
import { Excerpt } from './Excerpt';
import { IconAlert, IconRefresh, IconShield, IconTrash, IconX, Spinner } from './icons';

function Drawer({ title, onClose, children }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/20 backdrop-blur-[1px]" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col border-l border-slate-200 bg-white shadow-xl"
      >
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">{title}</div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close">
            <IconX />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </aside>
    </div>
  );
}

export function SourcePanel({ message, n, onSelect, onClose }: { message: Message; n: number; onSelect: (n: number) => void; onClose: () => void }) {
  const src = message.sources.find((s) => s.n === n) ?? message.sources[0];
  if (!src) return null;
  return (
    <Drawer
      onClose={onClose}
      title={
        <>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Source {src.n}</p>
          <h2 className="truncate text-base font-semibold">{src.documentName}</h2>
          <p className="text-sm text-slate-500">
            Version {src.version}
            {src.page ? ` · page ${src.page}` : ''}
            {src.section ? ` · ${src.section}` : ''}
          </p>
        </>
      }
    >
      {message.sources.length > 1 && (
        <div className="mb-4 flex flex-wrap gap-1.5">
          {message.sources.map((s) => (
            <button
              key={s.n}
              type="button"
              onClick={() => onSelect(s.n)}
              className={`rounded-md px-2 py-1 text-xs font-medium ${s.n === src.n ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
            >
              [{s.n}] {s.page ? `p. ${s.page}` : s.documentName.slice(0, 16)}
            </button>
          ))}
        </div>
      )}
      {src.outdated && (
        <p className="mb-3 flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" /> This passage is from version {src.version}, which has since been replaced. Its text is no longer used for new answers.
        </p>
      )}
      <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-400">Exact passage the answer used</p>
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
        <Excerpt text={src.excerpt} />
      </div>
    </Drawer>
  );
}

export function DocumentPanel({
  doc,
  onClose,
  onAsk,
  onDelete,
  onNewVersion,
}: {
  doc: DocumentItem;
  onClose: () => void;
  onAsk: (q: string) => void;
  onDelete: () => void;
  onNewVersion: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Drawer
      onClose={onClose}
      title={
        <>
          <h2 className="truncate text-base font-semibold">{doc.name}</h2>
          <p className="text-sm text-slate-500">
            {doc.status === 'ready' && `Version ${doc.version}${doc.pageCount ? ` · ${doc.pageCount} pages` : ''}${doc.chunkCount ? ` · ${doc.chunkCount} passages indexed` : ''}`}
            {doc.status === 'processing' && 'Indexing…'}
            {doc.status === 'failed' && 'Processing failed'}
          </p>
        </>
      }
    >
      {doc.status === 'failed' && <p className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{doc.error}</p>}
      {doc.status === 'processing' && (
        <p className="mb-4 flex items-center gap-2 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-700">
          <Spinner /> {doc.pendingVersion && doc.pendingVersion > 1 ? `Indexing version ${doc.pendingVersion}. The previous version is no longer used for answers.` : 'Indexing this document…'}
        </p>
      )}

      <section className="mb-6">
        <h3 className="mb-2 text-sm font-semibold text-slate-700">What&apos;s in this document</h3>
        {doc.brief ? (
          <>
            <p className="text-sm leading-relaxed text-slate-700">{doc.brief.summary}</p>
            {doc.brief.questions.length > 0 && (
              <div className="mt-3 flex flex-col gap-1.5">
                {doc.brief.questions.map((q) => (
                  <button key={q} type="button" onClick={() => onAsk(q)} className="rounded-lg border border-slate-200 px-3 py-2 text-left text-sm text-slate-700 hover:border-brand-300 hover:bg-brand-50">
                    {q}
                  </button>
                ))}
              </div>
            )}
            <p className="mt-2 text-xs text-slate-400">AI-generated overview. Answers in chat always cite the exact passage.</p>
          </>
        ) : (
          <p className="text-sm text-slate-500">{doc.status === 'ready' ? 'Overview is being prepared, or no language model is configured.' : 'Available once indexing finishes.'}</p>
        )}
      </section>

      <section className="mb-6">
        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-700">
          <IconShield className="h-4 w-4" /> Content checks
        </h3>
        {doc.warnings.length === 0 ? (
          <p className="text-sm text-slate-500">{doc.status === 'ready' ? 'Nothing unusual found.' : '—'}</p>
        ) : (
          <ul className="space-y-2">
            {doc.warnings.map((w, i) => (
              <li key={i} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <p className="flex gap-2">
                  <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{w.message}{w.page ? ` (page ${w.page})` : ''}</span>
                </p>
                {w.excerpt && <p className="mt-1.5 rounded bg-white/70 px-2 py-1 font-mono text-xs text-amber-950">“{w.excerpt}”</p>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {doc.versions && doc.versions.length > 0 && (
        <section className="mb-6">
          <h3 className="mb-2 text-sm font-semibold text-slate-700">Version history</h3>
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
            {doc.versions.map((v) => (
              <li key={v.version} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0">
                  <span className="font-medium">v{v.version}</span> <span className="text-slate-500">· {v.filename}</span>
                  <span className="block text-xs text-slate-400">Uploaded {new Date(`${v.created_at}Z`).toLocaleString()}</span>
                </span>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
                    v.status === 'ready' ? 'bg-emerald-50 text-emerald-700' : v.status === 'failed' ? 'bg-red-50 text-red-700' : v.status === 'processing' ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {v.status === 'ready' ? 'In use' : v.status === 'replaced' ? 'Replaced · text deleted' : v.status}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
        <input ref={input} type="file" accept={ACCEPT} className="hidden" onChange={(e) => e.target.files?.[0] && onNewVersion(e.target.files[0])} />
        <button type="button" onClick={() => input.current?.click()} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50">
          <IconRefresh /> Upload new version
        </button>
        <button type="button" onClick={onDelete} className="inline-flex items-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50">
          <IconTrash /> Delete document
        </button>
      </div>
      {doc.sizeBytes ? <p className="mt-3 text-xs text-slate-400">Current file: {formatBytes(doc.sizeBytes)}. The original file isn&apos;t stored; only its extracted text is kept.</p> : null}
    </Drawer>
  );
}
