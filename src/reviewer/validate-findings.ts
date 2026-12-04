import { REVIEW_LIMITS } from '../config/pilot-config.js';
import type { Finding, ReviewInput, ReviewResult } from './reviewer.interface.js';
import { rawReviewerPayloadSchema } from './schemas.js';

function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Validates raw reviewer output with Zod, verifies every finding references a supplied
 * file path and an exact changedNewLines line number, deduplicates, and caps at 3.
 * Any ungrounded finding is discarded and recorded in discardedFindingCount.
 */
export function validateReviewerPayload(rawPayload: unknown, input: ReviewInput): ReviewResult {
  const parsed = rawReviewerPayloadSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return {
      status: 'invalid',
      findings: [],
      discardedFindingCount: 0,
      errorCode: 'invalid_reviewer_schema',
    };
  }

  const allowedLinesByPath = new Map<string, Set<number>>();
  for (const file of input.files) {
    allowedLinesByPath.set(file.path, new Set(file.changedNewLines));
  }

  const accepted: Finding[] = [];
  const seenKeys = new Set<string>();
  let discardedFindingCount = 0;

  for (const finding of parsed.data.findings) {
    const allowedLines = allowedLinesByPath.get(finding.path);
    if (!allowedLines || !allowedLines.has(finding.line)) {
      discardedFindingCount += 1;
      continue;
    }

    const dedupeKey = `${finding.path}:${String(finding.line)}:${normalizeTitle(finding.title)}`;
    if (seenKeys.has(dedupeKey)) {
      continue;
    }
    seenKeys.add(dedupeKey);

    if (accepted.length < REVIEW_LIMITS.maxFindings) {
      accepted.push(finding);
    }
  }

  return {
    status: discardedFindingCount > 0 && accepted.length === 0 ? 'invalid' : 'ok',
    findings: accepted,
    discardedFindingCount,
    ...(discardedFindingCount > 0 && accepted.length === 0
      ? { errorCode: 'all_findings_ungrounded' }
      : {}),
  };
}
