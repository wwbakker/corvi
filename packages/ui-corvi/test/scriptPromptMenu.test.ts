import { expect, test } from "bun:test";

import { noticeFor, whyNotHere } from "../src/scripts-and-prompts/menu.ts";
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

test("a target for the window you are on fits only its kind of window, and says so elsewhere", () => {
  const agent = tab({ icon: "agent" });
  const shell = tab({ icon: "terminal" });
  // A prompt goes to the agent you are looking at; a script goes to a plain shell.
  expect(whyNotHere("prompt", promptActive.target, agent)).toBeUndefined();
  expect(whyNotHere("prompt", promptActive.target, shell)).toBe(
    "Switch to an agent's window first: this prompt goes into the window you are on",
  );
  expect(whyNotHere("script", scriptActive.target, shell)).toBeUndefined();
  expect(whyNotHere("script", scriptActive.target, agent)).toBe(
    "Switch to a shell first: this script runs in the window you are on",
  );
  // A target that names or starts its own window fits anywhere, with nothing on screen too.
  for (const active of [agent, shell, undefined]) {
    expect(whyNotHere("prompt", promptAgent.target, active)).toBeUndefined();
    expect(whyNotHere("script", scriptNew.target, active)).toBeUndefined();
  }
  // With no window at all, the server opens a shell for a script, and a prompt has no agent to go to.
  expect(whyNotHere("script", scriptActive.target, undefined)).toBeUndefined();
  expect(whyNotHere("prompt", promptActive.target, undefined)).toBe(
    "Open an agent's window first: this prompt goes into the window you are on",
  );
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
