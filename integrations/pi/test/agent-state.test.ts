import { test, expect } from "bun:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import reporter, { firstSentence, textOf } from "../src/agent-state.ts";

/** A fake pi whose events this test drives and whose `corvi status` calls it records. */
const fakePi = (
  options: { readonly oldCli?: boolean } = {},
): {
  readonly pi: ExtensionAPI;
  readonly emit: (event: string, value?: unknown) => Promise<void>;
  readonly statuses: string[];
  /** Every `corvi` call, whole: what the reporter said, and what an old `corvi` refused. */
  readonly calls: string[];
} => {
  const handlers = new Map<string, ((value: unknown) => void | Promise<void>)[]>();
  const statuses: string[] = [];
  const calls: string[] = [];
  const pi = {
    on: (event: string, handler: (value: unknown) => void | Promise<void>) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => undefined;
    },
    exec: async (_command: string, args: readonly string[]) => {
      calls.push(args.join(" "));
      // A `corvi` from before `--reason` refuses it as a usage error.
      if (options.oldCli === true && args.includes("--reason")) {
        return { code: 2, stdout: "", stderr: "unknown option --reason" };
      }
      statuses.push(args[0] === "status" ? (args[1] ?? "") : args.join(" "));
      return { code: 0, stdout: "", stderr: "" };
    },
    getSessionName: () => undefined,
  } as unknown as ExtensionAPI;
  return {
    pi,
    statuses,
    calls,
    emit: async (event, value) => {
      for (const handler of handlers.get(event) ?? []) await handler(value);
    },
  };
};

const withStatusEnv = async (heartbeat: string, work: () => Promise<void>): Promise<void> => {
  const savedSession = process.env.CORVI_SESSION_ID;
  const savedHeartbeat = process.env.CORVI_STATUS_HEARTBEAT_MS;
  process.env.CORVI_SESSION_ID = "w-heartbeat";
  process.env.CORVI_STATUS_HEARTBEAT_MS = heartbeat;
  try {
    await work();
  } finally {
    if (savedSession === undefined) delete process.env.CORVI_SESSION_ID;
    else process.env.CORVI_SESSION_ID = savedSession;
    if (savedHeartbeat === undefined) delete process.env.CORVI_STATUS_HEARTBEAT_MS;
    else process.env.CORVI_STATUS_HEARTBEAT_MS = savedHeartbeat;
  }
};

test("a working reporter re-publishes on the heartbeat and stops when it settles", async () => {
  await withStatusEnv("30", async () => {
    const { pi, emit, statuses } = fakePi();
    reporter(pi);
    await emit("agent_start");
    expect(statuses).toEqual(["working"]);
    await Bun.sleep(120); // several heartbeats
    expect(statuses.filter((status) => status === "working").length).toBeGreaterThanOrEqual(3);
    await emit("agent_settled");
    expect(statuses.at(-1)).toBe("waiting");
    const after = statuses.length;
    await Bun.sleep(120);
    expect(statuses.length).toBe(after); // the heartbeat stopped
  });
}, 10_000);

test("a settled run waits because it is done; a session that just started does not say why", async () => {
  await withStatusEnv("0", async () => {
    const { pi, emit, calls } = fakePi();
    reporter(pi);
    await emit("session_start");
    await emit("agent_start");
    await emit("agent_settled");
    expect(calls).toEqual([
      "status waiting --name pi",
      "status working --name pi",
      "status waiting --reason done --name pi",
    ]);
  });
});

test("a failed run waits for your input, with its error; a retry that succeeds is done", async () => {
  const said = { role: "assistant", content: [{ type: "text", text: "Reading." }], stopReason: "toolUse" };
  const error = { role: "assistant", content: [], stopReason: "error", errorMessage: "Quota exceeded" };
  const answer = { role: "assistant", content: [{ type: "text", text: "Done." }], stopReason: "stop" };
  await withStatusEnv("0", async () => {
    const { pi, emit, calls } = fakePi();
    reporter(pi);
    const settled = async (...runs: readonly (readonly unknown[])[]): Promise<string | undefined> => {
      await emit("agent_start");
      for (const messages of runs) await emit("agent_end", { messages });
      await emit("agent_settled");
      return calls.at(-1);
    };
    expect(await settled([said, error])).toBe(
      "status waiting --reason input --name pi --message Quota exceeded",
    );
    expect(await settled([error], [answer])).toBe("status waiting --reason done --name pi --message Done.");
    // A new session does not take over the old one's failure.
    await settled([error]);
    await emit("session_start");
    await emit("agent_settled");
    expect(calls.at(-1)).toBe("status waiting --reason done --name pi");
  });
});

test("a corvi older than the extension still hears the wait, without why", async () => {
  await withStatusEnv("0", async () => {
    const { pi, emit, calls, statuses } = fakePi({ oldCli: true });
    reporter(pi);
    await emit("agent_start");
    await emit("agent_settled");
    await Bun.sleep(20); // the refusal, then the plain wait
    expect(calls).toEqual([
      "status working --name pi",
      "status waiting --reason done --name pi",
      "status waiting --name pi",
    ]);
    expect(statuses).toEqual(["working", "waiting"]);
  });
});

test("session shutdown stops the heartbeat", async () => {
  await withStatusEnv("30", async () => {
    const { pi, emit, statuses } = fakePi();
    reporter(pi);
    await emit("agent_start");
    await Bun.sleep(80);
    await emit("session_shutdown");
    const after = statuses.length;
    await Bun.sleep(120);
    expect(statuses.length).toBe(after);
  });
}, 10_000);

test("the notification sentence is the first one, on a single line", () => {
  expect(firstSentence("I fixed the layout. Then I pushed.")).toBe("I fixed the layout.");
  expect(firstSentence("line one\n\nline two")).toBe("line one line two");
  // An answer that never ends a sentence is still said, just cut short and marked.
  const long = "a".repeat(300);
  expect(firstSentence(long)).toHaveLength(180);
  expect(firstSentence(long).endsWith("…")).toBe(true);
});

test("only an assistant's text is read, and nothing else", () => {
  expect(
    textOf({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "hmm" },
        { type: "text", text: "first" },
        { type: "text", text: "second" },
        { type: "toolCall", name: "bash" },
      ],
    }),
  ).toBe("first second");
  expect(textOf({ role: "user", content: [{ type: "text", text: "hello" }] })).toBe("");
  expect(textOf({ role: "assistant", content: "not an array" })).toBe("");
  expect(textOf(undefined)).toBe("");
});
