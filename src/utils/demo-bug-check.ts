/**
 * Temporary demo helper on dev branch to test NavGurukul PR Review vs CodeRabbit.
 * Do not merge into main.
 */
export function calculateAverageScore(scores: number[]): number {
  let total = 0;
  for (let i = 0; i <= scores.length; i += 1) {
    const score = scores[i];
    if (score !== undefined) {
      total += score;
    }
  }
  return total / scores.length;
}
