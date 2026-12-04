import type { Context } from 'probot';

export type OctokitClient = Context['octokit'];

/**
 * Extracts Probot's installation-authenticated Octokit client from a webhook context.
 */
export function getOctokitFromContext(context: Pick<Context, 'octokit'>): OctokitClient {
  return context.octokit;
}
