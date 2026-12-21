/**
 * The GitHub issues card: presentation of the linked issue's provider facts
 * (`linkedIssueFacts` in `./issues.ts`), separated from the `gh` operations so the facts can be
 * read without a widget.
 */
import type {
  WidgetDto as Widget,
  WidgetItemDto as WidgetItem,
  WidgetStateDto as WidgetState,
} from "@corvi/contracts/api";
import { refLabel, KEY, type GitHubIssue, type IssueRef } from "@corvi/contracts/integrations/github-issues";
import type { LinkedIssueFacts } from "./issues.ts";

const TITLE = "GitHub issues";

const stateOf = (issue: GitHubIssue): WidgetState =>
  issue.state.toLowerCase() === "closed" ? "ok" : "pending";

/** No issue linked reads as none, not as an error: a change may be made without one, and the
 * extension is not the boss of that. */
export const noIssueWidget: Widget = {
  integration: KEY,
  title: TITLE,
  state: "none",
  summary: "no issue linked",
  items: [],
};

/** The card: one row, the issue and where it stands. */
export const issueWidget = (ref: IssueRef, { repository, issue }: LinkedIssueFacts): Widget => {
  if (!repository || !issue) {
    return {
      integration: KEY,
      title: TITLE,
      state: "error",
      summary: repository ? `issue not found: #${ref.number}` : "not a GitHub repository",
      items: [],
    };
  }
  const item: WidgetItem = {
    label: `${refLabel(repository, ref)} ${issue.title}`,
    detail: [issue.state, ...issue.assignees, ...issue.labels].filter(Boolean).join(" · "),
    url: issue.url,
    state: stateOf(issue),
  };
  return { integration: KEY, title: TITLE, state: item.state ?? "none", summary: issue.state, items: [item] };
};
