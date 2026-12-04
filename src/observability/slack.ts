import type { Finding } from '../reviewer/reviewer.interface.js';
import type { FinalOutcome } from '../services/outcome.js';
import { AppError } from '../utils/errors.js';

export interface SlackNotifierConfig {
  botToken: string;
  defaultChannel?: string;
  maintainerId?: string;
  userMap: Record<string, string>;
  fetchImpl?: typeof fetch;
}

export interface SlackReviewAlertInput {
  repositoryFullName: string;
  pullNumber: number;
  headSha: string;
  prAuthor?: string | null;
  outcome: Exclude<FinalOutcome, 'in_progress'>;
  reasons: string[];
  findings: Finding[];
}

export interface SlackNotifier {
  notifyReviewCompleted(input: SlackReviewAlertInput): Promise<{ sentChannels: string[] }>;
}

/**
 * Parses SLACK_USER_MAP_JSON into a case-insensitive GitHub-login -> Slack-ID map.
 */
export function parseSlackUserMap(rawJson: string): Record<string, string> {
  const parsed = JSON.parse(rawJson) as Record<string, string>;
  const normalized: Record<string, string> = {};
  for (const [ghLogin, slackId] of Object.entries(parsed)) {
    const key = ghLogin.trim().toLowerCase();
    const val = slackId.trim();
    if (key.length > 0 && val.length > 0) {
      normalized[key] = val;
    }
  }
  return normalized;
}

/**
 * Routes Slack alerts by review outcome:
 * - needs_fixes or AI findings -> PR author DM (or defaultChannel if unmapped)
 * - pass or needs_human_review -> Maintainer DM (or defaultChannel if unset)
 */
export function resolveSlackTargets(params: {
  outcome: Exclude<FinalOutcome, 'in_progress'>;
  hasFindings: boolean;
  prAuthor?: string | null;
  userMap: Record<string, string>;
  maintainerId?: string;
  defaultChannel?: string;
}): string[] {
  const targets = new Set<string>();
  const authorLogin = params.prAuthor?.trim().toLowerCase();
  const authorSlackId = authorLogin ? params.userMap[authorLogin] : undefined;
  const maintainer = params.maintainerId?.trim();
  const fallback = params.defaultChannel?.trim();

  if (params.outcome === 'needs_fixes' || params.hasFindings) {
    if (authorSlackId) {
      targets.add(authorSlackId);
    } else if (fallback) {
      targets.add(fallback);
    }
  }

  if (params.outcome === 'pass' || params.outcome === 'needs_human_review') {
    if (maintainer) {
      targets.add(maintainer);
    } else if (fallback) {
      targets.add(fallback);
    }
  }

  return Array.from(targets);
}

export function formatSlackAlertText(input: SlackReviewAlertInput): string {
  const prUrl = `https://github.com/${input.repositoryFullName}/pull/${String(input.pullNumber)}`;
  const shaPrefix = input.headSha.slice(0, 7);
  const authorLabel = input.prAuthor ? `@${input.prAuthor}` : 'unknown';

  const labelMap: Record<Exclude<FinalOutcome, 'in_progress'>, string> = {
    pass: ':white_check_mark: *Pass*',
    needs_fixes: ':x: *Needs fixes*',
    needs_human_review: ':warning: *Needs human review*',
  };

  const lines: string[] = [
    `${labelMap[input.outcome]} — <${prUrl}|${input.repositoryFullName}#${String(input.pullNumber)}> (\`${shaPrefix}\`)`,
    `*Author:* ${authorLabel}`,
  ];

  for (const reason of input.reasons.slice(0, 3)) {
    lines.push(`• ${reason}`);
  }

  if (input.findings.length > 0) {
    lines.push('*Top findings:*');
    for (const f of input.findings.slice(0, 3)) {
      lines.push(`• \`${f.path}:${String(f.line)}\` — ${f.title}`);
    }
  }

  return lines.join('\n');
}

/**
 * Creates a Slack Bot notifier using Slack's chat.postMessage Web API.
 */
export function createSlackNotifier(config: SlackNotifierConfig): SlackNotifier {
  const fetchFn = config.fetchImpl ?? fetch;

  return {
    async notifyReviewCompleted(input: SlackReviewAlertInput): Promise<{ sentChannels: string[] }> {
      const targets = resolveSlackTargets({
        outcome: input.outcome,
        hasFindings: input.findings.length > 0,
        ...(input.prAuthor !== undefined ? { prAuthor: input.prAuthor } : {}),
        userMap: config.userMap,
        ...(config.maintainerId ? { maintainerId: config.maintainerId } : {}),
        ...(config.defaultChannel ? { defaultChannel: config.defaultChannel } : {}),
      });

      if (targets.length === 0) {
        return { sentChannels: [] };
      }

      const text = formatSlackAlertText(input);
      const sentChannels: string[] = [];

      for (const channel of targets) {
        const res = await fetchFn('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.botToken}`,
            'Content-Type': 'application/json; charset=utf-8',
          },
          body: JSON.stringify({
            channel,
            text,
            unfurl_links: false,
          }),
          signal: AbortSignal.timeout(5_000),
        });

        if (!res.ok) {
          throw new AppError(
            'slack_http_error',
            `Slack HTTP ${String(res.status)}`,
            res.status >= 500,
          );
        }

        const data = (await res.json()) as { ok?: boolean; error?: string };
        if (!data.ok) {
          throw new AppError(
            `slack_api_${data.error ?? 'unknown'}`,
            'Slack API returned ok=false',
            false,
          );
        }

        sentChannels.push(channel);
      }

      return { sentChannels };
    },
  };
}
