import { config } from '../config.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompleteOptions {
  temperature?: number;
  maxTokens?: number;
  onToken?: (token: string) => void;
  signal?: AbortSignal;
}

export interface LLM {
  readonly available: boolean;
  readonly model: string;
  complete(messages: ChatMessage[], opts?: CompleteOptions): Promise<string>;
}

/** Minimal client for any OpenAI-compatible /chat/completions endpoint, with SSE streaming. */
export class OpenAICompatibleLLM implements LLM {
  constructor(
    private baseUrl = config.llm.baseUrl,
    private apiKey = config.llm.apiKey,
    readonly model = config.llm.model,
    private timeoutMs = config.llm.timeoutMs,
  ) {}

  get available(): boolean {
    return Boolean(this.apiKey);
  }

  async complete(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<string> {
    if (!this.available) throw new Error('LLM is not configured');
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const stream = Boolean(opts.onToken);

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
        'x-title': 'DocuChat',
      },
      body: JSON.stringify({
        model: this.model,
        messages,
        temperature: opts.temperature ?? 0.1,
        max_tokens: opts.maxTokens ?? 900,
        stream,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`LLM request failed (${res.status}): ${body.slice(0, 300)}`);
    }

    if (!stream) {
      const json = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
      return json.choices?.[0]?.message?.content ?? '';
    }

    let full = '';
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        try {
          const json = JSON.parse(data) as { choices?: { delta?: { content?: string | null } }[] };
          const token = json.choices?.[0]?.delta?.content;
          if (token) {
            full += token;
            opts.onToken!(token);
          }
        } catch {
          // keep-alive comments / partial frames
        }
      }
    }
    return full;
  }
}

export function createLLM(): LLM {
  return new OpenAICompatibleLLM();
}
