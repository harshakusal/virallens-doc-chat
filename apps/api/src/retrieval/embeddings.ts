import { config } from '../config.js';

export interface Embedder {
  readonly dims: number;
  embedPassages(texts: string[]): Promise<Float32Array[]>;
  embedQuery(text: string): Promise<Float32Array>;
}

// bge models are trained with an instruction prefix on the query side only.
const BGE_QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

type FeatureExtractor = (
  input: string[],
  opts: { pooling: 'cls' | 'mean'; normalize: boolean },
) => Promise<{ data: Float32Array; dims: number[] }>;

/**
 * On-device embeddings via ONNX (transformers.js). Document text never leaves the
 * server to be embedded, which matters for a product whose users say
 * "my documents are private".
 */
export class LocalEmbedder implements Embedder {
  readonly dims = 384;
  private extractor: Promise<FeatureExtractor> | null = null;

  constructor(
    private model = config.embeddings.model,
    private cacheDir = config.embeddings.cacheDir,
  ) {}

  private load(): Promise<FeatureExtractor> {
    if (!this.extractor) {
      this.extractor = (async () => {
        const t = await import('@huggingface/transformers');
        t.env.cacheDir = this.cacheDir;
        const pipe = await t.pipeline('feature-extraction', this.model, { dtype: 'q8' });
        return pipe as unknown as FeatureExtractor;
      })();
      this.extractor.catch(() => {
        this.extractor = null; // allow retry after a transient download failure
      });
    }
    return this.extractor;
  }

  /** Warm the model at boot so the first upload is not slow. */
  warm(): void {
    this.load().catch((err) => console.error('[embeddings] warmup failed:', err.message));
  }

  private async run(texts: string[]): Promise<Float32Array[]> {
    const extractor = await this.load();
    const out: Float32Array[] = [];
    const batch = 16;
    for (let i = 0; i < texts.length; i += batch) {
      const slice = texts.slice(i, i + batch);
      const res = await extractor(slice, { pooling: 'cls', normalize: true });
      const dim = res.dims[res.dims.length - 1] ?? this.dims;
      for (let j = 0; j < slice.length; j++) {
        out.push(Float32Array.from(res.data.subarray(j * dim, (j + 1) * dim)));
      }
    }
    return out;
  }

  embedPassages(texts: string[]): Promise<Float32Array[]> {
    return this.run(texts);
  }

  async embedQuery(text: string): Promise<Float32Array> {
    const [v] = await this.run([BGE_QUERY_PREFIX + text]);
    return v!;
  }
}

/**
 * Deterministic bag-of-words hashing embedder. Used in tests and CI so they run
 * offline and fast; never used in production.
 */
export class HashEmbedder implements Embedder {
  readonly dims = 256;
  static readonly STOP = new Set('a an and are as at be by for from how in is it of on or that the this to was what when where which who why with'.split(' '));

  private vec(text: string): Float32Array {
    const v = new Float32Array(this.dims);
    const stop = HashEmbedder.STOP;
    const tokens = (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !stop.has(t));
    for (const tok of tokens) {
      let h = 2166136261;
      for (let i = 0; i < tok.length; i++) h = Math.imul(h ^ tok.charCodeAt(i), 16777619);
      v[Math.abs(h) % this.dims]! += 1;
    }
    let norm = 0;
    for (const x of v) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < v.length; i++) v[i]! /= norm;
    return v;
  }

  async embedPassages(texts: string[]): Promise<Float32Array[]> {
    return texts.map((t) => this.vec(t));
  }

  async embedQuery(text: string): Promise<Float32Array> {
    return this.vec(text);
  }
}

export function createEmbedder(): Embedder {
  return config.embeddings.provider === 'hash' ? new HashEmbedder() : new LocalEmbedder();
}

export const toBlob = (v: Float32Array): Buffer => Buffer.from(v.buffer, v.byteOffset, v.byteLength);

export const fromBlob = (b: Buffer): Float32Array =>
  new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/** Vectors are L2-normalised, so the dot product is the cosine similarity. */
export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}
