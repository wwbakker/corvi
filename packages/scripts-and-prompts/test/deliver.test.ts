import { expect, test } from "bun:test";
import { Effect } from "effect";

import type { Prompt } from "../src/prompt.ts";
import type { Script } from "../src/script.ts";
import type { NewWindowOptions } from "@corvi/terminals/model";
import {
  deliverPrompt,
  deliverScript,
  selectTargetWindow,
  type CandidateWindow,
  type DeliverContext,
  type Delivery,
  type DeliveryFailure,
  type RunSessions,
} from "../src/deliver.ts";

/** A RunSessions that records what it was asked to do. */
const recording = (): {
  sessions: RunSessions;
  calls: string[];
  started: { command: string; options: NewWindowOptions }[];
} => {
  const calls: string[] = [];
  const started: { command: string; options: NewWindowOptions }[] = [];
  const sessions: RunSessions = {
    newWindowRunning: (_id, _dir, command, options) => {
      started.push({ command, options });
      calls.push(`new:${command}`);
      return Effect.succeed(`w-${started.length}`);
    },
    pastePromptTo: (_id, window, text) => {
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

const prompt: Prompt = {
  label: "Review",
  target: "agent",
  start: "pi",
  submit: false,
  enabled: true,
  body: "Look at it",
};

const command: Script = {
  label: "Run the tests",
  target: "new",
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

/** One delivery: a script when the case names one, else a prompt (the review prompt by default). */
type Case = Partial<DeliverContext> & { readonly prompt?: Prompt; readonly script?: Script };

const request = (overrides: Case): Case => overrides;

const deliver = (
  sessions: RunSessions,
  { prompt: sent, script, ...overrides }: Case,
): Effect.Effect<Delivery, DeliveryFailure> => {
  const context: DeliverContext = {
    changeId: "PROJ-1",
    changeDir: "/changes/PROJ-1",
    key: "workspace:review",
    text: "Look at it",
    candidates: windows,
    ...overrides,
  };
  return script === undefined
    ? deliverPrompt(sessions, sent ?? prompt, context)
    : deliverScript(sessions, script, context);
};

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
    deliver(noSubmit.sessions, request({})).pipe(
      Effect.orElseSucceed(() => ({ submitted: false, started: false })),
    ),
  );
  expect(delivery).toEqual({ submitted: false, started: false, window: { id: "w-2", label: "pi working" } });
  expect(noSubmit.calls).toEqual(["paste:w-2:Look at it"]);

  const submitted = recording();
  Effect.runSync(
    deliver(submitted.sessions, request({ prompt: { ...prompt, submit: true } })).pipe(
      Effect.orElseSucceed(() => ({ submitted: false, started: false })),
    ),
  );
  expect(submitted.calls).toEqual(["paste:w-2:Look at it", "submit:w-2"]);
});

test("an agent asked for with none running starts one and pastes into it", () => {
  const { sessions, calls, started } = recording();
  const delivery: Delivery = Effect.runSync(
    deliver(sessions, request({ candidates: [], prompt: { ...prompt, submit: true } })).pipe(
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
  const unstarted: Prompt = { ...prompt, start: undefined };
  const failure = Effect.runSync(
    Effect.flip(deliver(sessions, request({ candidates: [], prompt: unstarted }))),
  );
  expect(failure).toEqual({ _tag: "NoWindowToRunIn" });
  expect(started).toEqual([]);
  expect(calls).toEqual([]);
});

test("a prompt into a new window without a start is refused rather than pasted into a shell", () => {
  const { sessions, calls, started } = recording();
  const unstarted: Prompt = { ...prompt, target: "new", start: undefined };
  const failure = Effect.runSync(Effect.flip(deliver(sessions, request({ prompt: unstarted }))));
  expect(failure).toEqual({ _tag: "NoWindowToRunIn" });
  expect(started).toEqual([]);
  expect(calls).toEqual([]);
});

test("a prompt into a new window uses its start, never a bare shell", () => {
  const { sessions, calls, started } = recording();
  Effect.runSync(
    deliver(sessions, request({ prompt: { ...prompt, target: "new", start: "pi" } })).pipe(
      Effect.orElseSucceed(() => ({ submitted: false, started: false })),
    ),
  );
  expect(started).toEqual([{ command: "pi", options: { keepOpen: false, agent: "agent" } }]);
  expect(calls).toEqual(["new:pi", "paste:w-1:Look at it"]);
});

test("a script window runs the body; a kept one freezes and announces the ending", () => {
  const plain = recording();
  Effect.runSync(
    deliver(
      plain.sessions,
      request({ script: { ...command, notify: false, keepOpen: false }, text: "bun test" }),
    ).pipe(Effect.orElseSucceed(() => ({ submitted: false, started: false }))),
  );
  expect(plain.started).toEqual([{ command: "bun test", options: { keepOpen: false } }]);

  const notified = recording();
  const delivery = Effect.runSync(
    deliver(notified.sessions, request({ script: command, text: "bun test" })).pipe(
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
    deliver(closing.sessions, request({ script: { ...command, keepOpen: false }, text: "bun test" })).pipe(
      Effect.orElseSucceed(() => ({ submitted: false, started: false })),
    ),
  );
  expect(closing.started[0]?.options).toEqual({
    keepOpen: "on-failure",
    announce: { label: "Run the tests", notify: true },
  });

  // Called only on failure: the window stays only for a failure, and only that is announced.
  const onFailure = recording();
  Effect.runSync(
    deliver(
      onFailure.sessions,
      request({ script: { ...command, notify: "on-failure", keepOpen: false }, text: "bun test" }),
    ).pipe(Effect.orElseSucceed(() => ({ submitted: false, started: false }))),
  );
  expect(onFailure.started[0]?.options).toEqual({
    keepOpen: "on-failure",
    announce: { label: "Run the tests", notify: "on-failure" },
  });
});

test("a script in the shell you are on is pasted and submitted; nowhere is a refusal", () => {
  const here = recording();
  const delivery: Delivery = Effect.runSync(
    deliver(
      here.sessions,
      request({ script: { ...command, target: "active" }, explicitWindow: "w-3", text: "bun test" }),
    ).pipe(Effect.orElseSucceed(() => ({ submitted: false, started: false }))),
  );
  expect(delivery.window).toEqual({ id: "w-3", label: "tests" });
  expect(here.calls).toEqual(["paste:w-3:bun test", "submit:w-3"]);

  const none = recording();
  const failure = Effect.runSync(
    Effect.flip(
      deliver(
        none.sessions,
        request({ script: { ...command, target: "active" }, candidates: [], text: "bun test" }),
      ),
    ),
  );
  expect(failure).toEqual({ _tag: "NoWindowToRunIn" });
  expect(none.calls).toEqual([]);
});

test("a prompt for the window you are on is pasted there only when it is an agent", () => {
  const active: Prompt = { ...prompt, target: "active", start: undefined };

  const onAgent = recording();
  const delivery: Delivery = Effect.runSync(deliver(onAgent.sessions, request({ prompt: active })));
  expect(delivery.window).toEqual({ id: "w-2", label: "pi working" });
  expect(onAgent.calls).toEqual(["paste:w-2:Look at it"]);

  // The menu was opened on a shell (or the CLI named one): refused, nothing written, no agent
  // borrowed from elsewhere.
  const onShell = recording();
  const failure = Effect.runSync(
    Effect.flip(deliver(onShell.sessions, request({ prompt: active, explicitWindow: "w-1" }))),
  );
  expect(failure).toEqual({ _tag: "WrongWindowKind", want: "agent", window: { id: "w-1", label: "shell" } });
  expect(onShell.calls).toEqual([]);
  expect(onShell.started).toEqual([]);

  // The window you are on is a shell, with an agent beside it: still refused.
  const shellActive = recording();
  const besideAgent = windows.map((w) => ({ ...w, active: w.window === "w-3" }));
  expect(
    Effect.runSync(
      Effect.flip(deliver(shellActive.sessions, request({ prompt: active, candidates: besideAgent }))),
    ),
  ).toEqual({ _tag: "WrongWindowKind", want: "agent", window: { id: "w-3", label: "tests" } });
  expect(shellActive.calls).toEqual([]);

  // No window at all: nothing to paste into, and a `start` does not make one — that is `agent`'s.
  const empty = recording();
  expect(
    Effect.runSync(
      Effect.flip(deliver(empty.sessions, request({ prompt: { ...active, start: "pi" }, candidates: [] }))),
    ),
  ).toEqual({ _tag: "NoWindowToRunIn" });
  expect(empty.started).toEqual([]);
});

test("a script for the window you are on is refused when that window is an agent", () => {
  const { sessions, calls, started } = recording();
  const failure = Effect.runSync(
    Effect.flip(deliver(sessions, request({ script: { ...command, target: "active" }, text: "bun test" }))),
  );
  expect(failure).toEqual({
    _tag: "WrongWindowKind",
    want: "plain",
    window: { id: "w-2", label: "pi working" },
  });
  expect(calls).toEqual([]);
  expect(started).toEqual([]);
});

test("a run of an onCreate script says which setup it is; another script's does not", () => {
  const setUp = recording();
  const script = { ...command, label: "Set up", onCreate: true };
  Effect.runSync(
    deliver(setUp.sessions, request({ script, key: "repository:set-up" })).pipe(
      Effect.orElseSucceed(() => undefined),
    ),
  );
  expect(setUp.started[0]?.options.setup).toEqual({ key: "repository:set-up", label: "Set up" });

  const plain = recording();
  Effect.runSync(
    deliver(plain.sessions, request({ script: command })).pipe(Effect.orElseSucceed(() => undefined)),
  );
  expect(plain.started[0]?.options.setup).toBeUndefined();
});

test("a script's window runs where the script says, and where the request says over that", async () => {
  const inContainer: Script = { ...command, backend: "container", container: "node" };
  const said = recording();
  await Effect.runPromise(deliver(said.sessions, { script: inContainer }));
  expect(said.started[0]?.options.runner).toEqual({ backend: "container", container: "node" });

  const asked = recording();
  await Effect.runPromise(deliver(asked.sessions, { script: inContainer, runner: { backend: "host" } }));
  expect(asked.started[0]?.options.runner).toEqual({ backend: "host" });

  // Nothing said by either: the window is placed by the change and the settings alone.
  const silent = recording();
  await Effect.runPromise(deliver(silent.sessions, { script: command }));
  expect(silent.started[0]?.options.runner).toBeUndefined();
});

test("a script for the shell you are on refuses to be asked to run elsewhere, and types nothing", async () => {
  const typed = recording();
  const result = await Effect.runPromise(
    Effect.result(
      deliver(typed.sessions, { script: { ...command, target: "active" }, runner: { container: "node" } }),
    ),
  );
  expect(result._tag).toBe("Failure");
  expect(JSON.stringify(result)).toContain("target: active");
  expect(typed.calls).toEqual([]);
});
