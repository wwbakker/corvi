/**
 * What an entry's context is, found out rather than asked for.
 *
 * An agent's call names its change and its pane; the server knows the rest: the change's
 * workspace and repositories, the harness profile the pane was started with (the window
 * registry), and the agent's name and session title (what its reporter last said through
 * `corvi status`). Anything that cannot be found is left out.
 */
import { hostname } from "node:os";
import type { Change } from "@corvi/changes/record";
import type { FeedbackMetadataDto, FeedbackSessionDto } from "@corvi/contracts/feedback";
import { records } from "../../terminals/server/registry.ts";
import { statusOf } from "../../terminals/server/status.ts";

/** The harness profile key of the window holding this pane, if the change has one. */
const harnessOf = (changeId: string, sessionId: string): string | undefined =>
  records(changeId).find((record) => record.panes.includes(sessionId))?.harness;

/** The metadata of a new entry in `workspace`, written from `change` (if any) by the agent in
 * `session` (if any). */
export const resolveMetadata = (input: {
  readonly workspace: string;
  readonly change?: Change;
  readonly session?: FeedbackSessionDto;
}): FeedbackMetadataDto => {
  const { workspace, change, session } = input;
  const status = session === undefined ? undefined : statusOf(session.sessionId, session.incarnation);
  const harness = change && session ? harnessOf(change.id, session.sessionId) : undefined;
  const machine = hostname();
  return {
    workspace,
    ...(machine ? { machine } : {}),
    ...(change ? { changeId: change.id } : {}),
    repositories: (change?.checkouts ?? []).map((checkout) => checkout.path),
    ...(harness ? { harness } : {}),
    ...(status?.name ? { agent: status.name } : {}),
    ...(status?.sessionName ? { sessionName: status.sessionName } : {}),
  };
};
