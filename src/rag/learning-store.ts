import type { PrismaClient } from '@prisma/client';
import type { SafeLogger } from '../observability/logger.js';
import { cosineSimilarity, jaccardOverlap, tokenizeText, type Embedder } from './embeddings.js';

export type LearningKind = 'human_feedback' | 'accepted_pattern' | 'rejected_pattern';

export interface RecordLearningInput {
  repositoryId: number;
  repositoryFullName: string;
  pullNumber: number;
  filePath: string;
  kind: LearningKind;
  title: string;
  lesson: string;
  codeContext?: string | null;
  sourceCommentId?: number | null;
  author?: string | null;
  score?: number;
}

export interface RetrievedLearning {
  id: string;
  kind: LearningKind;
  filePath: string;
  title: string;
  lesson: string;
  similarity: number;
}

export interface RetrieveLearningsQuery {
  repositoryFullName: string;
  files: Array<{ path: string; patch: string }>;
  limit?: number;
}

export interface LearningStore {
  recordLearning(input: RecordLearningInput): Promise<void>;
  retrieveRelevantLearnings(query: RetrieveLearningsQuery): Promise<RetrievedLearning[]>;
}

const MAX_TITLE_CHARS = 140;
const MAX_LESSON_CHARS = 600;
const MAX_CODE_CONTEXT_CHARS = 800;
const MAX_QUERY_CHARS = 2_000;
const CANDIDATE_LIMIT = 200;
const DEFAULT_TOP_K = 4;
const MIN_RELEVANCE_SCORE = 0.12;

export function buildLearningText(input: {
  filePath: string;
  kind: string;
  title: string;
  lesson: string;
  codeContext?: string | null;
}): string {
  return [
    `File: ${input.filePath}`,
    `Kind: ${input.kind}`,
    `Title: ${input.title}`,
    `Lesson: ${input.lesson}`,
    input.codeContext ? `Context:\n${input.codeContext}` : '',
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, MAX_QUERY_CHARS);
}

export function buildLearningQueryText(files: Array<{ path: string; patch: string }>): string {
  return files
    .map((file) => `File: ${file.path}\n${file.patch.slice(0, 500)}`)
    .join('\n---\n')
    .slice(0, MAX_QUERY_CHARS);
}

function normalizeKind(kind: string): LearningKind {
  if (kind === 'accepted_pattern' || kind === 'rejected_pattern' || kind === 'human_feedback') {
    return kind;
  }
  return 'human_feedback';
}

export interface PrismaLearningStoreOptions {
  embedder?: Embedder;
  logger?: SafeLogger;
}

/**
 * Postgres-backed RAG memory store for PR review learnings.
 * Uses Gemini vector embeddings + cosine similarity with lexical & file-path fallback,
 * requiring no Postgres extension (works on standard Render PostgreSQL).
 */
export function createPrismaLearningStore(
  prisma: PrismaClient,
  options: PrismaLearningStoreOptions = {},
): LearningStore {
  return {
    async recordLearning(input: RecordLearningInput): Promise<void> {
      const title = input.title.trim().slice(0, MAX_TITLE_CHARS);
      const lesson = input.lesson.trim().slice(0, MAX_LESSON_CHARS);
      if (!title || !lesson) {
        return;
      }

      const codeContext = input.codeContext?.trim().slice(0, MAX_CODE_CONTEXT_CHARS) ?? null;
      const embeddingText = buildLearningText({
        filePath: input.filePath,
        kind: input.kind,
        title,
        lesson,
        codeContext,
      });
      const embedding = options.embedder ? await options.embedder.embed(embeddingText) : [];

      const data = {
        repositoryId: BigInt(input.repositoryId),
        repositoryFullName: input.repositoryFullName,
        pullNumber: input.pullNumber,
        filePath: input.filePath,
        kind: input.kind,
        title,
        lesson,
        codeContext,
        author: input.author ?? null,
        score: input.score ?? 1,
        embedding,
      };

      if (input.sourceCommentId !== undefined && input.sourceCommentId !== null) {
        const sourceCommentId = BigInt(input.sourceCommentId);
        await prisma.reviewLearning.upsert({
          where: { sourceCommentId },
          create: {
            ...data,
            sourceCommentId,
          },
          update: {
            kind: data.kind,
            title: data.title,
            lesson: data.lesson,
            codeContext: data.codeContext,
            embedding: data.embedding,
          },
        });
      } else {
        await prisma.reviewLearning.create({ data });
      }

      options.logger?.info('Recorded review learning', {
        repositoryFullName: input.repositoryFullName,
        pullNumber: input.pullNumber,
        kind: input.kind,
        hasEmbedding: embedding.length > 0,
      });
    },

    async retrieveRelevantLearnings(query: RetrieveLearningsQuery): Promise<RetrievedLearning[]> {
      if (query.files.length === 0) {
        return [];
      }

      const candidates = await prisma.reviewLearning.findMany({
        where: { repositoryFullName: query.repositoryFullName },
        orderBy: { createdAt: 'desc' },
        take: CANDIDATE_LIMIT,
      });

      if (candidates.length === 0) {
        return [];
      }

      const queryText = buildLearningQueryText(query.files);
      const queryEmbedding = options.embedder ? await options.embedder.embed(queryText) : [];
      const queryTokens = tokenizeText(queryText);
      const changedPaths = new Set(query.files.map((f) => f.path));

      const ranked = candidates
        .map((row) => {
          const vectorScore =
            queryEmbedding.length > 0 && row.embedding.length === queryEmbedding.length
              ? Math.max(0, cosineSimilarity(queryEmbedding, row.embedding))
              : 0;

          const rowTokens = tokenizeText(
            `${row.filePath} ${row.title} ${row.lesson} ${row.codeContext ?? ''}`,
          );
          const lexicalScore = jaccardOverlap(queryTokens, rowTokens);
          const exactPathBonus = changedPaths.has(row.filePath) ? 0.25 : 0;
          const feedbackBoost = Math.min(0.1, Math.max(-0.1, (row.score - 1) * 0.03));

          const combined =
            queryEmbedding.length > 0 && row.embedding.length === queryEmbedding.length
              ? 0.7 * vectorScore + 0.2 * lexicalScore + exactPathBonus + feedbackBoost
              : 0.75 * lexicalScore + exactPathBonus + feedbackBoost;

          return {
            id: row.id,
            kind: normalizeKind(row.kind),
            filePath: row.filePath,
            title: row.title,
            lesson: row.lesson,
            similarity: Number(combined.toFixed(4)),
          };
        })
        .filter((item) => item.similarity >= MIN_RELEVANCE_SCORE)
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, query.limit ?? DEFAULT_TOP_K);

      return ranked;
    },
  };
}
