import { describe, expect, it } from 'vitest';
import { rawReviewerPayloadSchema, relativeSafePathSchema } from '../../src/reviewer/index.js';

describe('Security & contract hardening audit', () => {
  it('rejects absolute paths and path traversal segments', () => {
    expect(relativeSafePathSchema.safeParse('/etc/passwd').success).toBe(false);
    expect(relativeSafePathSchema.safeParse('../secret.ts').success).toBe(false);
    expect(relativeSafePathSchema.safeParse('src/../../secret.ts').success).toBe(false);
    expect(relativeSafePathSchema.safeParse('src/valid/file.ts').success).toBe(true);
  });

  it('rejects unknown/extra fields in model output via .strict() Zod schema', () => {
    const withExtraRootField = rawReviewerPayloadSchema.safeParse({
      findings: [],
      extraField: 'should-be-rejected',
    });
    expect(withExtraRootField.success).toBe(false);

    const withExtraFindingField = rawReviewerPayloadSchema.safeParse({
      findings: [
        {
          path: 'src/a.ts',
          line: 1,
          title: 'Bug',
          explanation: 'Details',
          suggestion: 'Fix',
          unexpectedToolCall: 'rm -rf /',
        },
      ],
    });
    expect(withExtraFindingField.success).toBe(false);
  });
});
