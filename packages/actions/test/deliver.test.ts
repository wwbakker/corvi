import { expect, test } from "bun:test";
import { Effect } from "effect";

import type { Action } from "../src/model.ts";
import type { NewWindowOptions } from "@corvi/terminals/model";
import {
  deliverAction,
  selectTargetWindow,
  type ActionSessions,
  type CandidateWindow,
  type DeliverRequest,
  type Delivery,
} from "../src/deliver.ts";

/** An ActionSessions that records what it was asked to do. */
const recording = (): {
  sessions: ActionSessions;
  calls: string[];
  started: { command: string; options: NewWindowOptions }[];
} => {
  const calls: string[] = [];
  const started: { command: string; options: NewWindowOptions }[] = [];
  const sessions: ActionSessions = {
    newWindowRunning: (_id, _dir, command, options) => {
      started.push({ command, options });
      calls.push(`new:${command}`);
      return Effect.succeed(`w-${started.length}`);
    },
    pastePromptTo: (window, text) => {
      calls.push(`paste:${window}:${text}`);
      return Effect.void;
    },
    submit: (window) => {
      calls.push(`submit:${window}`);
      return Effect.void;
    },
  };
  return { sessions, calls, started };
};

const prompt: Action = {
  label: "Review",
  kind: "prompt",
  target: "agent",
  start: "pi",
  submit: false,
  notify: false,
  keepOpen: false,
  onCreate: false,
  enabled: true,
  body: "Look at it",
};

const command: Action = {
  label: "Run the tests",
  kind: "command",
  target: "new",
  submit: false,
  notify: true,
  keepOpen: true,
  onCreate: false,
  enabled: true,
  body: "bun test",
};

const windows: readonly CandidateWindow[] = [
  { window: "w-1", label: "shell", kind: "plain", active: false },
  { window: "w-2", label: "pi working", kind: "agent", active: true },
  { window: "w-3", label: "tests", kind: "plain", active: false },
];

const request = (overrides: Partial<DeliverRequest>): DeliverRequest => ({
  changeId: "PROJ-1",
  changeDir: "/changes/PROJ-1",
  action: prompt,
  text: "Look at it",
  candidates: windows,
  ...overrides,
});

test("the window rule: the one you are on when it fits, else the leftmost that does", () => {
  expect(selectTargetWindow(windows, "agent")?.window).toBe("w-2"); // active and an agent
  expect(selectTargetWindow(windows, "agent", "w-1")?.window).toBe("w-2"); // on a shell: leftmost agent
  expect(selectTargetWindow(windows, "here", "w-3")?.window).toBe("w-3"); // the window the menu was on
  expect(selectTargetWindow(windows, "here")?.window).toBe("w-2");
  expect(
    selectTargetWindow(
      windows.filter((w) => w.kind === "plain"),
      "agent",
    ),
  ).toBeUndefined();
});

test("a prompt to the agent is pasted and left for reading; submit sends it", () => {
  const noSubmit = recording();
  const delivery = Effect.runSync(
    deliverAction(noSubmit.sessions, request({})).pipe(
      Effect.orElseSucceed(() => ({ submitted: false, started: false })),
    ),
  );
  expect(delivery).toEqual({ submitted: false, started: false, window: { id: "w-2", label: "pi working" } });
  expect(noSubmit.calls).toEqual(["paste:w-2:Look at it"]);

  const submitted = recording();
  Effect.runSync(
    deliverAction(submitted.sessions, request({ action: { ...prompt, submit: true } })).pipe(
      Effect.orElseSucceed(() => ({ submitted: false, started: false })),
    ),
  );
  expect(submitted.calls).toEqual(["paste:w-2:Look at it", "submit:w-2"]);
});

test("an agent asked for with none running starts one and pastes into it", () => {
  const { sessions, calls, started } = recording();
  const delivery: Delivery = Effect.runSync(
    deliverAction(sessions, request({ candidates: [], action: { ...prompt, submit: true } })).pipe(
      Effect.orElseSucceed(() => ({ submitted: false, started: false })),
    ),
  );
  expect(delivery.started).toBe(true);
  expect(delivery.window?.id).toBe("w-1");
  expect(started).toEqual([{ command: "pi", options: { keepOpen: false, agent: "agent" } }]);
  expect(calls).toEqual(["new:pi", "paste:w-1:Look at it", "submit:w-1"]);
});

test("an agent asked for with none running and no start has no window, and starts nothing", () => {
  const { sessions, calls, started } = recording();
  const unstarted: Action = { ...prompt, start: undefined };
  const failure = Effect.runSync(
    Effect.flip(deliverAction(sessions, request({ candidates: [], action: unstarted }))),
  );
  expect(failure).toEqual({ _tag: "NoWindowForAction" });
  expect(started).toEqual([]);
  expect(calls).toEqual([]);
});

test("a prompt into a new window without a start is refused rather than pasted into a shell", () => {
  const { sessions, calls, started } = recording();
  const unstarted: Action = { ...prompt, target: "new", start: undefined };
  const failure = Effect.runSync(Effect.flip(deliverAction(sessions, request({ action: unstarted }))));
  expect(failure).toEqual({ _tag: "NoWindowForAction" });
  expect(started).toEqual([]);
  expect(calls).toEqual([]);
});

test("a prompt into a new window uses its start, never a bare shell", () => {
  const { sessions, calls, started } = recording();
  Effect.runSync(
    deliverAction(sessions, request({ action: { ...prompt, target: "new", start: "pi" } })).pipe(
      Effect.orElseSucceed(() => ({ submitted: false, started: false })),
    ),
  );
  expect(started).toEqual([{ command: "pi", options: { keepOpen: false, agent: "agent" } }]);
  expect(calls).toEqual(["new:pi", "paste:w-1:Look at it"]);
});

test("a command window runs the body; a kept one freezes and announces the ending", () => {
  const plain = recording();
  Effect.runSync(
    deliverAction(
      plain.sessions,
      request({ action: { ...command, notify: false, keepOpen: false }, text: "bun test" }),
    ).pipe(Effect.orElseSucceed(() => ({ submitted: false, started: false }))),
  );
  expect(plain.started).toEqual([{ command: "bun test", options: { keepOpen: false } }]);

  const notified = recording();
  const delivery = Effect.runSync(
    deliverAction(notified.sessions, request({ action: command, text: "bun test" })).pipe(
      Effect.orElseSucceed(() => ({ submitted: false, started: false })),
    ),
  );
  expect(delivery).toEqual({ submitted: true, started: true, window: { id: "w-1" } });
  expect(notified.started[0]?.options).toEqual({
    keepOpen: true,
    announce: { label: "Run the tests", notify: true },
  });

  // Notified but not kept: the window stays only for a failure, and the ending is still announced.
  const closing = recording();
  Effect.runSync(
    deliverAction(
      closing.sessions,
      request({ action: { ...command, keepOpen: false }, text: "bun test" }),
    ).pipe(Effect.orElseSucceed(() => ({ submitted: false, started: false }))),
  );
  expect(closing.started[0]?.options).toEqual({
    keepOpen: "on-failure",
    announce: { label: "Run the tests", notify: true },
  });

  // Called only on failure: the window stays only for a failure, and only that is announced.
  const onFailure = recording();
  Effect.runSync(
    deliverAction(
      onFailure.sessions,
      request({ action: { ...command, notify: "on-failure", keepOpen: false }, text: "bun test" }),
    ).pipe(Effect.orElseSucceed(() => ({ submitted: false, started: false }))),
  );
  expect(onFailure.started[0]?.options).toEqual({
    keepOpen: "on-failure",
    announce: { label: "Run the tests", notify: "on-failure" },
  });
});

test("a command in the shell you are on is pasted and submitted; nowhere is a refusal", () => {
  const here = recording();
  const delivery: Delivery = Effect.runSync(
    deliverAction(
      here.sessions,
      request({ action: { ...command, target: "active" }, explicitWindow: "w-3", text: "bun test" }),
    ).pipe(Effect.orElseSucceed(() => ({ submitted: false, started: false }))),
  );
  expect(delivery.window).toEqual({ id: "w-3", label: "tests" });
  expect(here.calls).toEqual(["paste:w-3:bun test", "submit:w-3"]);

  const none = recording();
  const failure = Effect.runSync(
    Effect.flip(
      deliverAction(
        none.sessions,
        request({ action: { ...command, target: "active" }, candidates: [], text: "bun test" }),
      ),
    ),
  );
  expect(failure).toEqual({ _tag: "NoWindowForAction" });
  expect(none.calls).toEqual([]);
});

test("a prompt for the window you are on is pasted there only when it is an agent", () => {
  const active: Action = { ...prompt, target: "active", start: undefined };

  const onAgent = recording();
  const delivery: Delivery = Effect.runSync(deliverAction(onAgent.sessions, request({ action: active })));
  expect(delivery.window).toEqual({ id: "w-2", label: "pi working" });
  expect(onAgent.calls).toEqual(["paste:w-2:Look at it"]);

  // The menu was opened on a shell (or the CLI named one): refused, nothing written, no agent
  // borrowed from elsewhere.
  const onShell = recording();
  const failure = Effect.runSync(
    Effect.flip(deliverAction(onShell.sessions, request({ action: active, explicitWindow: "w-1" }))),
  );
  expect(failure).toEqual({ _tag: "WrongWindowKind", want: "agent", window: { id: "w-1", label: "shell" } });
  expect(onShell.calls).toEqual([]);
  expect(onShell.started).toEqual([]);

  // The window you are on is a shell, with an agent beside it: still refused.
  const shellActive = recording();
  const besideAgent = windows.map((w) => ({ ...w, active: w.window === "w-3" }));
  expect(
    Effect.runSync(
      Effect.flip(deliverAction(shellActive.sessions, request({ action: active, candidates: besideAgent }))),
    ),
  ).toEqual({ _tag: "WrongWindowKind", want: "agent", window: { id: "w-3", label: "tests" } });
  expect(shellActive.calls).toEqual([]);

  // No window at all: nothing to paste into, and a `start` does not make one — that is `agent`'s.
  const empty = recording();
  expect(
    Effect.runSync(
      Effect.flip(
        deliverAction(empty.sessions, request({ action: { ...active, start: "pi" }, candidates: [] })),
      ),
    ),
  ).toEqual({ _tag: "NoWindowForAction" });
  expect(empty.started).toEqual([]);
});

test("a command for the window you are on is refused when that window is an agent", () => {
  const { sessions, calls, started } = recording();
  const failure = Effect.runSync(
    Effect.flip(
      deliverAction(sessions, request({ action: { ...command, target: "active" }, text: "bun test" })),
    ),
  );
  expect(failure).toEqual({
    _tag: "WrongWindowKind",
    want: "plain",
    window: { id: "w-2", label: "pi working" },
  });
  expect(calls).toEqual([]);
  expect(started).toEqual([]);
});
