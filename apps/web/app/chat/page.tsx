'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DocumentList, UploadZone } from '@/components/DocumentList';
import { IconChat, IconMenu, IconPlus, IconSend, IconTrash, IconX, Spinner } from '@/components/icons';
import { Logo } from '@/components/Logo';
import { MessageView } from '@/components/MessageView';
import { DocumentPanel, SourcePanel } from '@/components/Panels';
import { api, ApiError, askStream, type Conversation, type DocumentItem, type Message } from '@/lib/api';

interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'error';
}

export default function ChatPage() {
  const router = useRouter();
  const [me, setMe] = useState<{ email: string } | null>(null);
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [input, setInput] = useState('');
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [cite, setCite] = useState<{ message: Message; n: number } | null>(null);
  const [openDoc, setOpenDoc] = useState<DocumentItem | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [sidebar, setSidebar] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const toast = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace('/login');
      else toast((err as Error).message, 'error');
    },
    [router, toast],
  );

  const loadDocs = useCallback(async () => {
    const { documents } = await api<{ documents: DocumentItem[] }>('/documents');
    setDocs(documents);
    return documents;
  }, []);

  const loadConversations = useCallback(async () => {
    const { conversations } = await api<{ conversations: Conversation[] }>('/conversations');
    setConversations(conversations);
  }, []);

  useEffect(() => {
    api<{ user: { email: string } }>('/auth/me')
      .then(({ user }) => {
        setMe(user);
        return Promise.all([loadDocs(), loadConversations()]);
      })
      .catch(handleAuthError);
  }, [handleAuthError, loadDocs, loadConversations]);

  // Poll while anything is indexing (also picks up the AI overview when it lands).
  const processing = docs.some((d) => d.status === 'processing');
  const missingBrief = docs.some((d) => d.status === 'ready' && !d.brief && Date.now() - Date.parse(`${d.updatedAt}Z`) < 90_000);
  useEffect(() => {
    if (!processing && !missingBrief) return;
    const t = setInterval(() => loadDocs().catch(() => {}), processing ? 1500 : 4000);
    return () => clearInterval(t);
  }, [processing, missingBrief, loadDocs]);

  // Keep an open document panel in sync with fresh data.
  useEffect(() => {
    if (!openDoc) return;
    const fresh = docs.find((d) => d.id === openDoc.id);
    if (!fresh) setOpenDoc(null);
    else if (fresh.updatedAt !== openDoc.updatedAt || fresh.status !== openDoc.status || !!fresh.brief !== !!openDoc.brief) {
      api<{ document: DocumentItem }>(`/documents/${fresh.id}`).then(({ document }) => setOpenDoc(document)).catch(() => {});
    }
  }, [docs, openDoc]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  async function openConversation(id: string) {
    setSidebar(false);
    setActiveId(id);
    try {
      const { conversation } = await api<{ conversation: { messages: Message[] } }>(`/conversations/${id}`);
      setMessages(conversation.messages);
    } catch (err) {
      handleAuthError(err);
    }
  }

  function newChat() {
    setActiveId(null);
    setMessages([]);
    setSidebar(false);
    textarea.current?.focus();
  }

  async function deleteConversation(id: string) {
    await api(`/conversations/${id}`, { method: 'DELETE' }).catch(handleAuthError);
    if (id === activeId) newChat();
    loadConversations().catch(() => {});
  }

  async function upload(files: File[], documentId?: string) {
    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      if (documentId) form.append('documentId', documentId);
      try {
        const res = await api<{ unchanged: boolean; isNewVersion: boolean; document: DocumentItem }>('/documents', { method: 'POST', body: form });
        if (res.unchanged) toast(`“${file.name}” is identical to the current version, so nothing changed.`);
        else if (res.isNewVersion)
          toast(`Uploading version ${res.document.pendingVersion} of “${res.document.name}”. The previous version is no longer used for answers.`);
      } catch (err) {
        handleAuthError(err);
      }
    }
    loadDocs().catch(() => {});
  }

  async function deleteDoc(doc: DocumentItem) {
    if (!confirm(`Delete “${doc.name}”?\n\nIts text, every version and any answers built from it will be permanently erased.`)) return;
    try {
      const res = await api<{ redactedAnswers: number }>(`/documents/${doc.id}`, { method: 'DELETE' });
      toast(`Deleted “${doc.name}”${res.redactedAnswers ? ` and removed ${res.redactedAnswers} answer${res.redactedAnswers > 1 ? 's' : ''} based on it` : ''}.`);
      setOpenDoc(null);
      setSelected((s) => {
        const n = new Set(s);
        n.delete(doc.id);
        return n;
      });
      await loadDocs();
      if (activeId) openConversation(activeId);
    } catch (err) {
      handleAuthError(err);
    }
  }

  async function send(text?: string) {
    const content = (text ?? input).trim();
    if (!content || streamingId) return;
    setInput('');
    setOpenDoc(null);
    let conversationId = activeId;
    try {
      if (!conversationId) {
        const { conversation } = await api<{ conversation: Conversation }>('/conversations', { method: 'POST', body: '{}' });
        conversationId = conversation.id;
        setActiveId(conversation.id);
      }
      const now = new Date().toISOString();
      const userMsg: Message = { id: `u-${now}`, role: 'user', content, status: 'ok', sources: [], warnings: [], createdAt: now };
      const pendingId = `a-${now}`;
      const pending: Message = { id: pendingId, role: 'assistant', content: '', status: 'ok', sources: [], warnings: [], createdAt: now };
      setMessages((m) => [...m, userMsg, pending]);
      setStreamingId(pendingId);
      setStage('searching');
      const scope = selected.size ? [...selected] : undefined;
      const result = await askStream(conversationId, content, scope, {
        onStage: setStage,
        onToken: (t) => setMessages((m) => m.map((x) => (x.id === pendingId ? { ...x, content: x.content + t } : x))),
      });
      setMessages((m) => m.map((x) => (x.id === pendingId ? result.message : x.id === userMsg.id ? { ...x, id: result.userMessageId } : x)));
    } catch (err) {
      setMessages((m) => m.filter((x) => !x.id.startsWith('a-')));
      handleAuthError(err);
    } finally {
      setStreamingId(null);
      setStage(null);
      loadConversations().catch(() => {});
    }
  }

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    router.replace('/login');
  }

  const readyDocs = docs.filter((d) => d.status === 'ready');
  const suggestions = useMemo(() => readyDocs.flatMap((d) => d.brief?.questions.slice(0, 2) ?? []).slice(0, 4), [readyDocs]);

  const sidebarContent = (
    <div className="flex h-full flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <Logo />
        <button type="button" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200 md:hidden" onClick={() => setSidebar(false)} aria-label="Close menu">
          <IconX />
        </button>
      </div>
      <button type="button" onClick={newChat} className="flex items-center justify-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-brand-700">
        <IconPlus /> New chat
      </button>

      <section className="min-h-0">
        <h2 className="mb-2 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Documents <span className="font-normal normal-case text-slate-400">{readyDocs.length} ready</span>
        </h2>
        <UploadZone compact onFiles={(f) => upload(f)} />
        <div className="mt-2 max-h-[38vh] overflow-y-auto">
          <DocumentList
            docs={docs}
            selected={selected}
            onToggle={(id) =>
              setSelected((s) => {
                const n = new Set(s);
                if (n.has(id)) n.delete(id);
                else n.add(id);
                return n;
              })
            }
            onOpen={(d) => {
              setSidebar(false);
              api<{ document: DocumentItem }>(`/documents/${d.id}`).then(({ document }) => setOpenDoc(document)).catch(handleAuthError);
            }}
            onDelete={deleteDoc}
          />
        </div>
      </section>

      <section className="flex min-h-0 flex-1 flex-col">
        <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Chats</h2>
        <ul className="-mx-1 flex-1 space-y-0.5 overflow-y-auto">
          {conversations.length === 0 && <li className="px-2 text-sm text-slate-500">No chats yet.</li>}
          {conversations.map((c) => (
            <li key={c.id} className="group flex items-center">
              <button
                type="button"
                onClick={() => openConversation(c.id)}
                className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${c.id === activeId ? 'bg-white font-medium text-slate-900 shadow-sm' : 'text-slate-600 hover:bg-white'}`}
              >
                <IconChat className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="truncate">{c.title}</span>
              </button>
              <button type="button" onClick={() => deleteConversation(c.id)} className="rounded p-1 text-slate-400 opacity-100 hover:text-red-600 sm:opacity-0 sm:group-hover:opacity-100" aria-label="Delete chat">
                <IconTrash className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      </section>

      <div className="flex items-center justify-between gap-2 border-t border-slate-200 pt-3 text-sm">
        <span className="truncate text-slate-600" title={me?.email}>{me?.email}</span>
        <button type="button" onClick={logout} className="shrink-0 rounded-lg px-2 py-1 text-slate-600 hover:bg-slate-200">
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex h-dvh overflow-hidden">
      <aside className="hidden w-80 shrink-0 border-r border-slate-200 bg-slate-100/70 md:block">{sidebarContent}</aside>
      {sidebar && (
        <div className="fixed inset-0 z-30 bg-slate-900/30 md:hidden" onClick={() => setSidebar(false)}>
          <aside className="h-full w-80 max-w-[85vw] bg-slate-100" onClick={(e) => e.stopPropagation()}>
            {sidebarContent}
          </aside>
        </div>
      )}

      <main className="flex min-w-0 flex-1 flex-col bg-white">
        <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 md:hidden">
          <button type="button" onClick={() => setSidebar(true)} className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100" aria-label="Open menu">
            <IconMenu />
          </button>
          <Logo />
        </header>

        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
            {messages.length === 0 ? (
              <div className="pt-6 sm:pt-12">
                <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Ask your documents</h1>
                <p className="mt-2 text-slate-600">Every answer links to the exact passage it came from. If the answer isn&apos;t in your files, DocuChat says so instead of guessing.</p>
                {readyDocs.length === 0 && !processing ? (
                  <div className="mt-8">
                    <UploadZone onFiles={(f) => upload(f)} />
                  </div>
                ) : processing && readyDocs.length === 0 ? (
                  <p className="mt-8 flex items-center gap-2 text-brand-700">
                    <Spinner /> Indexing your documents…
                  </p>
                ) : (
                  suggestions.length > 0 && (
                    <div className="mt-8">
                      <p className="mb-2 text-sm font-medium text-slate-500">Try asking</p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {suggestions.map((q) => (
                          <button key={q} type="button" onClick={() => send(q)} className="rounded-xl border border-slate-200 px-4 py-3 text-left text-sm text-slate-700 transition hover:border-brand-300 hover:bg-brand-50">
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>
                  )
                )}
              </div>
            ) : (
              <div className="space-y-6">
                {messages.map((m) => (
                  <MessageView key={m.id} message={m} streaming={m.id === streamingId} stage={stage} onCite={(message, n) => setCite({ message, n })} />
                ))}
                <div ref={bottom} />
              </div>
            )}
          </div>
        </div>

        <div className="border-t border-slate-200 bg-white px-4 pb-4 pt-3 sm:px-6">
          <div className="mx-auto max-w-3xl">
            {selected.size > 0 && (
              <div className="mb-2 flex items-center gap-2 text-xs text-slate-600">
                <span className="rounded-full bg-brand-50 px-2 py-0.5 font-medium text-brand-700">
                  Searching {selected.size} of {readyDocs.length} documents
                </span>
                <button type="button" onClick={() => setSelected(new Set())} className="text-slate-500 underline hover:text-slate-700">
                  Search all
                </button>
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
              className="flex items-end gap-2 rounded-2xl border border-slate-300 bg-white p-2 shadow-sm focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-100"
            >
              <textarea
                ref={textarea}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
                rows={1}
                maxLength={2000}
                placeholder={readyDocs.length ? 'Ask a question about your documents…' : 'Upload a document to start asking questions'}
                className="max-h-40 min-h-[2.5rem] flex-1 resize-none bg-transparent px-2 py-2 text-[15px] outline-none placeholder:text-slate-400"
              />
              <button type="submit" disabled={!input.trim() || !!streamingId} aria-label="Send" className="grid h-10 w-10 place-items-center rounded-xl bg-brand-600 text-white transition hover:bg-brand-700 disabled:opacity-40">
                {streamingId ? <Spinner /> : <IconSend />}
              </button>
            </form>
            <p className="mt-2 text-center text-xs text-slate-400">Answers come only from your documents. Check cited passages for important decisions.</p>
          </div>
        </div>
      </main>

      {cite && <SourcePanel message={cite.message} n={cite.n} onSelect={(n) => setCite({ ...cite, n })} onClose={() => setCite(null)} />}
      {openDoc && (
        <DocumentPanel
          doc={openDoc}
          onClose={() => setOpenDoc(null)}
          onAsk={(q) => send(q)}
          onDelete={() => deleteDoc(openDoc)}
          onNewVersion={(f) => upload([f], openDoc.id)}
        />
      )}

      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex max-w-sm flex-col gap-2">
        {toasts.map((t) => (
          <div key={t.id} role="status" className={`pointer-events-auto rounded-xl px-4 py-3 text-sm shadow-lg ${t.tone === 'error' ? 'bg-red-600 text-white' : 'bg-slate-900 text-white'}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
