'use client';

import { useRef, useState } from 'react';
import type { DocumentItem } from '@/lib/api';
import { IconAlert, IconFile, IconInfo, IconTrash, IconUpload, Spinner } from './icons';

export const ACCEPT = '.pdf,.docx,.txt,.md,.csv';

export function UploadZone({ onFiles, compact }: { onFiles: (files: File[]) => void; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onFiles(Array.from(e.dataTransfer.files));
      }}
      onClick={() => input.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
      className={`cursor-pointer rounded-xl border-2 border-dashed text-center transition ${
        over ? 'border-brand-500 bg-brand-50' : 'border-slate-300 hover:border-brand-400 hover:bg-white'
      } ${compact ? 'px-3 py-3' : 'px-6 py-10'}`}
    >
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <div className={`flex items-center justify-center gap-2 ${compact ? 'text-sm' : 'flex-col text-base'}`}>
        <IconUpload className={compact ? 'h-4 w-4 text-brand-600' : 'h-8 w-8 text-brand-600'} />
        <span className="font-medium text-slate-700">{compact ? 'Upload documents' : 'Drop documents here or click to upload'}</span>
      </div>
      {!compact && <p className="mt-1 text-sm text-slate-500">PDF, Word, TXT, Markdown or CSV · up to 25 MB each</p>}
    </div>
  );
}

export function DocumentList({
  docs,
  selected,
  onToggle,
  onOpen,
  onDelete,
}: {
  docs: DocumentItem[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onOpen: (doc: DocumentItem) => void;
  onDelete: (doc: DocumentItem) => void;
}) {
  if (!docs.length) return <p className="px-1 py-2 text-sm text-slate-500">No documents yet.</p>;
  return (
    <ul className="space-y-1">
      {docs.map((d) => {
        const flagged = d.warnings.some((w) => w.code === 'possible_prompt_injection' || w.code === 'hidden_text');
        return (
          <li key={d.id} className="group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white">
            <input
              type="checkbox"
              aria-label={`Ask only selected documents: ${d.name}`}
              title="Limit questions to selected documents"
              checked={selected.has(d.id)}
              disabled={d.status !== 'ready'}
              onChange={() => onToggle(d.id)}
              className="h-3.5 w-3.5 shrink-0 accent-brand-600"
            />
            <button type="button" onClick={() => onOpen(d)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <IconFile className="h-4 w-4 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-800">{d.name}</span>
                <span className="block truncate text-xs text-slate-500">
                  {d.status === 'processing' ? (
                    <span className="inline-flex items-center gap-1 text-brand-600">
                      <Spinner className="h-3 w-3" /> {d.pendingVersion && d.pendingVersion > 1 ? `Indexing v${d.pendingVersion}…` : 'Indexing…'}
                    </span>
                  ) : d.status === 'failed' ? (
                    <span className="text-red-600">Failed: {d.error}</span>
                  ) : (
                    <>
                      v{d.version}
                      {d.pageCount ? ` · ${d.pageCount} page${d.pageCount === 1 ? '' : 's'}` : ''}
                      {flagged && <span className="ml-1 text-amber-600">· review</span>}
                    </>
                  )}
                </span>
              </span>
              {flagged && <IconAlert className="h-4 w-4 shrink-0 text-amber-500" />}
            </button>
            <div className="flex shrink-0 items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
              <button type="button" onClick={() => onOpen(d)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={`Details for ${d.name}`}>
                <IconInfo />
              </button>
              <button type="button" onClick={() => onDelete(d)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={`Delete ${d.name}`}>
                <IconTrash />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
