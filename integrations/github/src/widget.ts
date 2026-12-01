/**
 * The GitHub pull-request card's rows: presentation of the provider facts in `./client.ts`
 * (`prFacts`) and `./checks.ts`, so workflows and the CLI can read the facts without a widget.
 */
import { baseName } from "@corvi/contracts/paths";
import { Effect } from "effect";
import { worstItem } from "@corvi/contracts/display";
import type { ChangeWireDto as Change, WidgetItemDto as WidgetItem } from "@corvi/contracts/api";
import { Cache, Changes, GitFacts, Shell, Workspace } from "@corvi/contracts/capabilities";
import type { BadRequestError } from "@corvi/contracts/errors";
import { checksState, prFacts, readiness, type PrFacts } from "./client.ts";
import { checkItems } from "./checks.ts";
import { describeStack } from "./stacks.ts";

/** One pull request's row. The repository is the parent row in the tree, so these labels do not
 * repeat it. */
export const prRow = (repo: string, facts: PrFacts): WidgetItem => {
  const label = "pull request";
  switch (facts.kind) {
    case "unavailable":
      return { label, detail: facts.message, state: "error" };
    case "no-worktree":
      return { label, detail: "no worktree", state: "none" };
    case "no-pull-request":
      return {
        label: "no pull request",
        detail: "not pushed yet",
        state: "none",
        actions: [{ id: "create", label: "Push & create PR", arg: repo }],
      };
    case "rate-limited":
      return {
        label: `#${facts.pr.number} ${facts.pr.title}`,
        detail: facts.message,
        url: facts.pr.url,
        state: "warn",
      };
    case "found": {
      const { pr } = facts;
      // A merged or closed pull request is not waiting for anything, so it only says so.
      const settled = ["MERGED", "CLOSED"].includes(pr.state);
      // No check text: the dot carries the check state and the runs are listed underneath. Draft,
      // merged and closed are the exceptions, since nothing else on the row says so. Comment
      // counts are the one thing you cannot see anywhere else on this page.
      const notable = pr.isDraft ? "draft" : settled ? pr.state.toLowerCase() : undefined;
      // Surprising enough to say: the work goes to a branch with another name.
      const elsewhere = facts.pushedAs ? `pushed as ${facts.pushedAs}` : undefined;
      const status = settled ? { text: "", tone: undefined } : readiness(pr, facts.unresolved);
      return {
        label: `#${pr.number} ${pr.title}`,
        // The stack goes last: it describes the work around this pull request, not its state.
        detail:
          [notable, elsewhere, status.text, facts.stack && describeStack(facts.stack)]
            .filter(Boolean)
            .join(" · ") || undefined,
        detailTone: status.tone,
        url: pr.url,
        state: pr.state === "MERGED" ? "ok" : checksState(pr).state,
      };
    }
  }
};

/** The pull request for this change in `repo`, plus its row. The number stays even when the
 * token is out: the repository row uses it to ask for the checks, whose warn row says the same. */
export const prItem = (
  change: Change,
  repo: string,
): Effect.Effect<{ number?: number; item: WidgetItem }, BadRequestError, Changes | GitFacts | Cache> =>
  Effect.map(prFacts(change, repo), (facts) => ({
    number: facts.kind === "found" || facts.kind === "rate-limited" ? facts.pr.number : undefined,
    item: prRow(repo, facts),
  }));

/** repository > pull request > checks, as one collapsible tree per repository. */
export const repoItem = (
  change: Change,
  repo: string,
): Effect.Effect<WidgetItem, BadRequestError, Changes | Shell | Workspace | Cache | GitFacts> =>
  Effect.gen(function* () {
    const { number, item: pr } = yield* prItem(change, repo);
    const checks = number ? yield* checkItems(change, repo, number) : [];
    return {
      label: baseName(repo),
      state: worstItem([pr, ...checks]),
      children: [{ ...pr, children: checks.length ? checks : undefined }],
    };
  });
