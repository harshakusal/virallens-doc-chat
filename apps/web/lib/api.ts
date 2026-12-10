export interface IngestWarning {
  code: string;
  message: string;
  excerpt?: string;
  page?: number | null;
}

export interface DocumentItem {
  id: string;
  name: string;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  version: number | null;
  pendingVersion: number | null;
  versionCount: number;
  pageCount: number | null;
  chunkCount: number | null;
  sizeBytes: number | null;
  warnings: IngestWarning[];
  brief: { summary: string; questions: string[] } | null;
  updatedAt: string;
  versions?: { version: number; filename: string; status: string; error: string | null; created_at: string; replaced_at: string | null; page_count: number | null }[];
}

export interface Source {
  n: number;
  chunkId: number;
  documentId: string;
  documentName: string;
  version: number;
  page: number | null;
  section: string | null;
  excerpt: string;
  outdated: boolean;
}

export type MessageStatus = 'ok' | 'no_answer' | 'unverified' | 'extractive' | 'no_documents' | 'error' | 'redacted';

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  sources: Source[];
  warnings: { code: string; message: string }[];
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt?: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: init.body instanceof FormData ? init.headers : { 'content-type': 'application/json', ...init.headers },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export interface StreamHandlers {
  onStage?: (stage: string) => void;
  onToken?: (t: string) => void;
}

/** POST a question and consume the Server-Sent Events answer stream. */
export async function askStream(
  conversationId: string,
  content: string,
  documentIds: string[] | undefined,
  handlers: StreamHandlers,
  signal?: AbortSignal,
): Promise<{ userMessageId: string; message: Message }> {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ content, documentIds }),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, data.error ?? 'Request failed');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const event = /^event: (.*)$/m.exec(frame)?.[1];
      const dataLine = /^data: (.*)$/m.exec(frame)?.[1];
      if (!event || !dataLine) continue;
      const data = JSON.parse(dataLine);
      if (event === 'token') handlers.onToken?.(data.t);
      else if (event === 'stage') handlers.onStage?.(data.stage);
      else if (event === 'done') return data;
      else if (event === 'error') throw new ApiError(500, data.error);
    }
  }
  throw new ApiError(500, 'The answer stream ended unexpectedly.');
}

export const formatBytes = (n: number | null) =>
  n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`;
