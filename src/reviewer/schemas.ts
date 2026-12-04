import { z } from 'zod';

export const relativeSafePathSchema = z
  .string()
  .min(1)
  .max(500)
  .refine((p) => !p.startsWith('/') && !p.split(/[\\/]/).includes('..'), {
    error: 'Path must be relative and must not contain traversal segments',
  });

export const changedFileInputSchema = z.object({
  path: relativeSafePathSchema,
  previousPath: relativeSafePathSchema.optional(),
  status: z.enum(['added', 'modified', 'removed', 'renamed']),
  patch: z.string().min(1),
  changedNewLines: z.array(z.number().int().positive()),
  changedLineCount: z.number().int().nonnegative(),
});

export const skippedFileSchema = z.object({
  path: relativeSafePathSchema,
  reason: z.enum([
    'missing_patch',
    'removed_file',
    'generated_or_minified',
    'unparseable_patch',
    'file_limit_exceeded',
    'line_budget_exceeded',
  ]),
});

export const reviewInputSchema = z.object({
  repositoryFullName: z.string().min(1),
  pullNumber: z.number().int().positive(),
  headSha: z.string().min(1),
  files: z.array(changedFileInputSchema),
  skippedFiles: z.array(skippedFileSchema),
});

export const findingSchema = z
  .object({
    path: relativeSafePathSchema,
    line: z.number().int().positive(),
    title: z.string().min(1).max(200),
    explanation: z.string().min(1).max(2000),
    suggestion: z.string().min(1).max(2000),
  })
  .strict();

/**
 * Schema for raw model/reviewer JSON output before semantic path/line validation.
 * Uses .strict() to reject unknown model fields per docs/CONTRACTS.md.
 */
export const rawReviewerPayloadSchema = z
  .object({
    findings: z.array(findingSchema).max(20),
  })
  .strict();

export const reviewResultSchema = z
  .object({
    status: z.enum(['ok', 'unavailable', 'invalid']),
    findings: z.array(findingSchema).max(3),
    discardedFindingCount: z.number().int().nonnegative(),
    errorCode: z.string().min(1).optional(),
  })
  .strict();
