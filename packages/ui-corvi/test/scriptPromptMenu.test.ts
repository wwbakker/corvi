import { expect, test } from "bun:test";

import { applicablePrompts, applicableScripts, noticeFor } from "../src/scripts-and-prompts/menu.ts";
import type { PromptSummaryDto, ScriptSummaryDto } from "@corvi/contracts/scripts-and-prompts";
import type { TerminalWindow } from "../src/domain/terminal.ts";

const tab = (over: Partial<TerminalWindow>): TerminalWindow => ({
  index: 0,
  id: "@1",
  label: "shell",
  detail: "",
  attention: false,
  active: true,
  activity: false,
  panes: ["@1"],
  activePane: "@1",
  ...over,
});

const promptActive: PromptSummaryDto = {
  key: "workspace:ask",
  label: "Ask",
  target: "active",
  source: "workspace",
};
const promptAgent: PromptSummaryDto = {
  key: "workspace:tell",
  label: "Tell",
  target: "agent",
  source: "workspace",
};
const scriptActive: ScriptSummaryDto = {
  key: "workspace:run",
  label: "Run",
  target: "active",
  source: "workspace",
};
const scriptNew: ScriptSummaryDto = {
  key: "workspace:new",
  label: "New",
  target: "new",
  source: "workspace",
};

test("an active target is offered where its delivery makes sense", () => {
  const agent = tab({ icon: "agent" });
  const shell = tab({ icon: "terminal" });
  // A prompt goes to the agent you are looking at; a script goes to a plain shell.
  expect(applicablePrompts([promptActive, promptAgent], agent)).toEqual([promptActive, promptAgent]);
  expect(applicablePrompts([promptActive, promptAgent], shell)).toEqual([promptAgent]);
  expect(applicableScripts([scriptActive, scriptNew], shell)).toEqual([scriptActive, scriptNew]);
  expect(applicableScripts([scriptActive, scriptNew], agent)).toEqual([scriptNew]);
  // With nothing on screen, only the targets that name their own window.
  expect(applicablePrompts([promptActive, promptAgent], undefined)).toEqual([promptAgent]);
  expect(applicableScripts([scriptActive, scriptNew], undefined)).toEqual([scriptNew]);
});

test("the notice names the window it went to and what happened there", () => {
  const window = { id: "@2", label: "orders-api (pi)" };
  expect(noticeFor("Ask", "prompt", { submitted: false, started: false, window })).toBe(
    "Pasted into orders-api (pi) — read it and send it",
  );
  expect(noticeFor("Ask", "prompt", { submitted: true, started: false, window })).toBe(
    "Sent to orders-api (pi)",
  );
  expect(noticeFor("Run", "script", { submitted: true, started: false, window })).toBe(
    'Running "Run" in orders-api (pi)',
  );
  // A started window has no presented label yet; a label-less one falls back to its id.
  expect(noticeFor("New", "script", { submitted: true, started: true })).toBe(
    'Running "New" in a new window',
  );
  expect(noticeFor("Ask", "prompt", { submitted: false, started: true })).toBe(
    'Started a window and pasted "Ask"',
  );
  expect(noticeFor("Ask", "prompt", { submitted: false, started: false, window: { id: "@7" } })).toBe(
    "Pasted into @7 — read it and send it",
  );
});
