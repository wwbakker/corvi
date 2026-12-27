/** What a window that wants you, or a run that ended with its window, says as a notice. */
import type { NoticeDto } from "@corvi/contracts/event-log";
import type { ProjectRef } from "@corvi/contracts/projects";

import type { WantsYou } from "../../terminals/server/attention.ts";
import type { PresentedWindow } from "../../terminals/server/presenter.ts";
import type { EndedRun } from "../../terminals/server/window-reads.ts";
import { noticeFor } from "./notify.ts";

/** Whose window it is: what the notice opens. */
export type NoticeSubject = { readonly change: string } | (ProjectRef & { readonly orchestrator?: boolean });

/** An orchestrator is told of only when it needs input: it ends a turn after every pickup, which is no
 * news. */
export const windowNotice = (
  of: NoticeSubject,
  workspace: string | undefined,
  window: PresentedWindow,
  wants: WantsYou,
): NoticeDto | undefined => {
  if ("project" in of && of.orchestrator === true && wants !== "input") return undefined;
  const subject =
    "change" in of
      ? { change: of.change }
      : {
          workspace: of.workspace,
          project: of.project,
          ...(of.orchestrator === undefined ? {} : { orchestrator: of.orchestrator }),
        };
  return noticeFor(
    !window.agent ? "script.ended" : wants === "input" ? "agent.input" : "agent.done",
    workspace,
    {
      ...subject,
      window: window.id,
      label: window.label,
      ...(window.note ? { note: window.note } : {}),
      ...(window.attentionReason ? { reason: window.attentionReason } : {}),
    },
  );
};

export const endedRunNotice = (run: EndedRun, workspace: string | undefined): NoticeDto | undefined =>
  noticeFor("script.ended", workspace, {
    change: run.change,
    window: run.window,
    label: run.label,
    note: "finished with exit code 0",
    closed: true,
  });
