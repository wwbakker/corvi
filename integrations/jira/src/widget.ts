/**
 * Jira dashboard card presentation and settings-page field definitions, separated from the Jira
 * workflow/transport operations in `./index.ts` and `./jira.ts`.
 */
import { Effect, Result } from "effect";
import type {
  WidgetDto as Widget,
  WidgetItemDto as WidgetItem,
  WidgetStateDto as WidgetState,
} from "@corvi/contracts/api";
import { Cache, swr } from "@corvi/contracts/capabilities";
import { jiraFetch, siteBaseUrl } from "./jiraHttp.ts";
import { issueFrom, siteKey, type IssueJson, type Site } from "./jira.ts";

/** Jira is the slowest of the sources and the least volatile. */
const ISSUE_TTL = 60_000;

export const stateOf = (status: string): WidgetState => {
  const s = status.toLowerCase();
  if (s.includes("done") || s.includes("closed") || s.includes("resolved")) return "ok";
  if (s.includes("progress") || s.includes("review")) return "pending";
  return "none";
};

/** Render one Jira ticket's widget card; a read failure becomes a red card rather than failing. */
export const jiraWidgetStatus = (site: Site, key: string): Effect.Effect<Widget, never, Cache> =>
  Effect.gen(function* () {
    const found = yield* Effect.result(
      swr(
        `jira:${siteKey(site)}:issue:${key}`,
        ISSUE_TTL,
        Effect.map(
          jiraFetch<IssueJson>(`/rest/api/3/issue/${key}`, {
            site,
            query: { fields: "summary,status,assignee,issuetype" },
          }),
          issueFrom,
        ),
      ),
    );
    if (Result.isFailure(found)) {
      const e = found.failure;
      return {
        integration: "jira",
        title: "Jira",
        state: "error",
        summary: e instanceof Error ? e.message : `issue not found: ${key}`,
        items: [],
      };
    }
    const issue = found.success;
    const base = siteBaseUrl(site);
    const item: WidgetItem = {
      label: `${issue.key} ${issue.summary}`,
      detail: [issue.status, issue.assignee].filter(Boolean).join(" · "),
      url: base ? `${base}/browse/${issue.key}` : undefined,
      state: stateOf(issue.status),
    };
    return {
      integration: "jira",
      title: "Jira",
      state: item.state ?? "none",
      summary: issue.status,
      items: [item],
    };
  });

/** Settings-page field declarations for a Jira site (global and per-workspace scopes). */
export const siteFields = {
  server: {
    key: "server",
    label: "Server",
    placeholder: "https://example.atlassian.net",
    hint: "Which Jira: the site's own address.",
  },
  email: {
    key: "email",
    label: "Account email",
    placeholder: "you@example.com",
    hint: "The Atlassian account the token belongs to — the username half of basic auth.",
  },
  project: {
    key: "project",
    label: "Project",
    placeholder: "PROJ",
    hint: "The project key. Issues are created in it, and its board is found from it.",
  },
  board: {
    key: "board",
    label: "Board",
    placeholder: "169",
    hint: "The board the issue table comes from, by id — only needed when Corvi cannot pick one, and the error then says why.",
  },
  token: {
    key: "token",
    label: "API token",
    placeholder: "ATATT…",
    secret: true,
    hint: "Stored in this config file and used instead of the environment's token. Leave the mask to keep it, clear the field to fall back to the variable below.",
  },
  tokenEnv: {
    key: "tokenEnv",
    label: "Token variable",
    placeholder: "JIRA_API_TOKEN",
    hint: "Which environment variable holds this site's token, when none is stored here. Naming one here is how a second client keeps its own token.",
  },
} as const;
