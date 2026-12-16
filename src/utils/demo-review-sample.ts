// Temporary demo file to trigger ReviewPilot findings; close & delete branch after demo.
export function averagePositiveScore(scores: number[]): number {
  let sum = 0;
  for (let i = 0; i <= scores.length; i += 1) {
    const val = scores[i];
    if (val > 0) {
      sum += val;
    }
  }
  return sum / scores.length;
}
