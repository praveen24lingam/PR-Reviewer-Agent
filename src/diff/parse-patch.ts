export interface ParsedPatch {
  changedNewLines: number[];
  hunkCount: number;
}

const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * Parses a GitHub unified diff patch and returns sorted, unique new-side line numbers
 * that were added or modified. Returns null if the patch contains no valid hunk headers.
 */
export function parseUnifiedPatch(patch: string): ParsedPatch | null {
  const lines = patch.split(/\r?\n/);
  const changedSet = new Set<number>();
  let hunkCount = 0;
  let currentNewLine = 0;
  let inHunk = false;

  for (const line of lines) {
    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      const startStr = hunkMatch[1];
      if (!startStr) {
        return null;
      }
      currentNewLine = Number.parseInt(startStr, 10);
      hunkCount += 1;
      inHunk = true;
      continue;
    }

    if (!inHunk) {
      continue;
    }

    // GitHub's per-file `patch` has no `---`/`+++` file headers, so inside a hunk a line
    // such as "+++i" is an added line whose content is "++i". Classify by first char only.
    if (line.startsWith('+')) {
      changedSet.add(currentNewLine);
      currentNewLine += 1;
    } else if (line.startsWith('-')) {
      // Deletion only advances old-side line numbers
      continue;
    } else if (line.startsWith('\\')) {
      // "\ No newline at end of file" does not advance line numbers
      continue;
    } else if (line.startsWith(' ') || line === '') {
      currentNewLine += 1;
    }
  }

  if (hunkCount === 0) {
    return null;
  }

  return {
    changedNewLines: Array.from(changedSet).sort((a, b) => a - b),
    hunkCount,
  };
}
