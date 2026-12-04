import { GoogleGenAI } from '@google/genai';

export interface Embedder {
  embed(text: string): Promise<number[]>;
}

export interface GeminiEmbedderClientLike {
  models: {
    embedContent(params: {
      model: string;
      contents: string;
      config?: {
        abortSignal?: AbortSignal;
      };
    }): Promise<{
      embeddings?: Array<{ values?: number[] | undefined }> | undefined;
    }>;
  };
}

export interface GeminiEmbedderOptions {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  client?: GeminiEmbedderClientLike;
}

const DEFAULT_EMBEDDING_MODEL = 'text-embedding-004';
const DEFAULT_EMBED_TIMEOUT_MS = 5_000;
const MAX_EMBED_CHARS = 4_000;

/**
 * Creates a Gemini embedding client with a hard timeout that returns `[]` on
 * transient/network errors so RAG never blocks or fails a PR review.
 */
export function createGeminiEmbedder(options: GeminiEmbedderOptions): Embedder {
  const client: GeminiEmbedderClientLike =
    options.client ?? new GoogleGenAI({ apiKey: options.apiKey });
  const model = options.model?.trim() || DEFAULT_EMBEDDING_MODEL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS;

  return {
    async embed(text: string): Promise<number[]> {
      const normalized = text.trim().slice(0, MAX_EMBED_CHARS);
      if (normalized.length === 0) {
        return [];
      }

      try {
        const response = await client.models.embedContent({
          model,
          contents: normalized,
          config: {
            abortSignal: AbortSignal.timeout(timeoutMs),
          },
        });
        const values = response.embeddings?.[0]?.values;
        return Array.isArray(values) && values.every((n) => typeof n === 'number') ? values : [];
      } catch {
        return [];
      }
    },
  };
}

/**
 * Computes cosine similarity in [-1, 1] between two equal-length vectors.
 * Returns 0 when either vector is empty, mismatched, or zero-norm.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }

  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Tokenizes paths and code/prose identifiers for lightweight lexical fallback matching
 * when vector embeddings are unavailable or empty.
 */
export function tokenizeText(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3);
  return new Set(tokens);
}

export function jaccardOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) {
      intersection += 1;
    }
  }

  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}
