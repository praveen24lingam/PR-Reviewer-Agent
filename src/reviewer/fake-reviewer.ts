import type { ReviewInput, Reviewer, ReviewResult } from './reviewer.interface.js';
import { validateReviewerPayload } from './validate-findings.js';

export type FakeReviewerScenario =
  | 'clean'
  | 'one_finding'
  | 'three_findings'
  | 'unavailable'
  | 'invalid'
  | 'duplicate_findings'
  | 'wrong_file'
  | 'unchanged_line'
  | 'missing_coverage';

/**
 * Deterministic local Reviewer implementation for tests and pre-LLM integration.
 */
export class FakeReviewer implements Reviewer {
  private readonly scenario: FakeReviewerScenario;

  constructor(scenario: FakeReviewerScenario = 'clean') {
    this.scenario = scenario;
  }

  public review(input: ReviewInput): Promise<ReviewResult> {
    if (this.scenario === 'unavailable') {
      return Promise.resolve({
        status: 'unavailable',
        findings: [],
        discardedFindingCount: 0,
        errorCode: 'fake_provider_unavailable',
      });
    }

    if (this.scenario === 'invalid') {
      return Promise.resolve(validateReviewerPayload({ malformed: true }, input));
    }

    const firstFile = input.files[0];
    const firstLine = firstFile?.changedNewLines[0] ?? 1;
    const secondLine = firstFile?.changedNewLines[1] ?? firstLine;
    const thirdLine = firstFile?.changedNewLines[2] ?? secondLine;

    if (this.scenario === 'clean' || this.scenario === 'missing_coverage' || !firstFile) {
      return Promise.resolve(validateReviewerPayload({ findings: [] }, input));
    }

    if (this.scenario === 'one_finding') {
      return Promise.resolve(
        validateReviewerPayload(
          {
            findings: [
              {
                path: firstFile.path,
                line: firstLine,
                title: 'Potential null dereference',
                explanation: 'The value may be undefined on the error path.',
                suggestion: 'Add a guard before accessing properties.',
              },
            ],
          },
          input,
        ),
      );
    }

    if (this.scenario === 'three_findings') {
      return Promise.resolve(
        validateReviewerPayload(
          {
            findings: [
              {
                path: firstFile.path,
                line: firstLine,
                title: 'Missing boundary check',
                explanation: 'Input array may be empty.',
                suggestion: 'Return early when length is zero.',
              },
              {
                path: firstFile.path,
                line: secondLine,
                title: 'Unhandled promise rejection',
                explanation: 'Async call is not awaited or caught.',
                suggestion: 'Await the call and handle errors.',
              },
              {
                path: firstFile.path,
                line: thirdLine,
                title: 'Missing unit test for edge case',
                explanation: 'No test covers empty or malformed input.',
                suggestion: 'Add a unit test for the edge case.',
              },
            ],
          },
          input,
        ),
      );
    }

    if (this.scenario === 'duplicate_findings') {
      return Promise.resolve(
        validateReviewerPayload(
          {
            findings: [
              {
                path: firstFile.path,
                line: firstLine,
                title: 'Potential null dereference',
                explanation: 'First copy.',
                suggestion: 'Guard against undefined.',
              },
              {
                path: firstFile.path,
                line: firstLine,
                title: '  potential   null dereference ',
                explanation: 'Duplicate copy with different casing/spacing.',
                suggestion: 'Guard against undefined.',
              },
            ],
          },
          input,
        ),
      );
    }

    if (this.scenario === 'wrong_file') {
      return Promise.resolve(
        validateReviewerPayload(
          {
            findings: [
              {
                path: 'src/nonexistent-hallucinated-file.ts',
                line: 10,
                title: 'Hallucinated file finding',
                explanation: 'References a file not in the PR diff.',
                suggestion: 'Should be discarded.',
              },
            ],
          },
          input,
        ),
      );
    }

    // unchanged_line
    const maxLine = Math.max(...firstFile.changedNewLines, 0);
    return Promise.resolve(
      validateReviewerPayload(
        {
          findings: [
            {
              path: firstFile.path,
              line: maxLine + 500,
              title: 'Unchanged line finding',
              explanation: 'References a line not modified in the diff.',
              suggestion: 'Should be discarded.',
            },
          ],
        },
        input,
      ),
    );
  }
}
