import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { launchOf, opencodeWindowLaunch, typedTurn } from "../src/harness.ts";

test("pi is launched with the session id, name, model and thinking level", () => {
  const launch = launchOf({
    harness: "pi",
    sessionId: "reviewer-123",
    label: "Reviewer",
    cwd: "/c/subagents/reviewer-123",
    model: "zai/glm-5.3-flash",
    effort: "high",
  });
  expect(launch).toEqual({
    command: "pi",
    args: [
      "--session-id",
      "reviewer-123",
      "--name",
      "Reviewer",
      "--model",
      "zai/glm-5.3-flash",
      "--thinking",
      "high",
    ],
  });
});

test("pi omits the model and effort when the profile does not set them", () => {
  const launch = launchOf({ harness: "pi", sessionId: "s", label: "L", cwd: "/c" });
  expect(launch.args).toEqual(["--session-id", "s", "--name", "L"]);
});

test("an opencode session is made with its model, then opened, without a thinking level", () => {
  const launch = (model?: string): { readonly command: string; readonly args: readonly string[] } =>
    launchOf({
      harness: "opencode",
      sessionId: "ses_1",
      label: "L",
      cwd: "/c",
      effort: "high",
      ...(model === undefined ? {} : { model }),
    });
  const session = { id: "ses_1", title: "L", location: { directory: "/c" } };
  const made = (model?: string): unknown => JSON.parse(launch(model).args.at(-1) ?? "");

  expect(launch().command).toBe("sh");
  expect(launch().args[1]).toContain("opencode api --standalone session.create");
  expect(launch().args[1]).toContain(
    'CORVI_OPENCODE_SESSION_ID=$id exec opencode --standalone --session "$id" "$@"',
  );
  expect(launch().args[3]).toBe("ses_1");
  expect(made()).toEqual(session);
  expect(made("zai/glm-5.3")).toEqual({ ...session, model: { providerID: "zai", id: "glm-5.3" } });
  // A model's own name may hold slashes; only the first separates the provider.
  expect(made("router/zai/glm-5.3#high")).toEqual({
    ...session,
    model: { providerID: "router", id: "zai/glm-5.3", variant: "high" },
  });
  expect(made("glm-5.3")).toEqual(session);
});

test("agy continues its directory's conversation, with that directory trusted for the session", () => {
  expect(
    launchOf({
      harness: "antigravity",
      sessionId: "s",
      label: "L",
      cwd: "/c/s",
      model: "gemini-4-neon",
      effort: "high",
    }),
  ).toEqual({
    command: "agy",
    args: [
      "--settings",
      '{"trustedWorkspaces":["/c/s"]}',
      "--model",
      "gemini-4-neon",
      "--effort",
      "high",
      "--continue",
    ],
  });
  // A level agy does not accept is not passed.
  expect(
    launchOf({ harness: "antigravity", sessionId: "s", label: "L", cwd: "/c", effort: "off" }).args,
  ).toEqual(["--settings", '{"trustedWorkspaces":["/c"]}', "--continue"]);
  // The message to start on goes in at launch, as text only; pi and opencode ask for theirs.
  const prompt = "Review it.\r\nThen /help.\u001b[2J";
  expect(
    launchOf({ harness: "antigravity", sessionId: "s", label: "L", cwd: "/c", prompt }).args.slice(-3),
  ).toEqual(["--continue", "-i", "Review it.\nThen /help.[2J"]);
  expect(launchOf({ harness: "pi", sessionId: "s", label: "L", cwd: "/c", prompt }).args).not.toContain("-i");
});

test("claude resumes its session, or makes it, with its model, effort and first message", () => {
  const id = "7d0c6a51-1111-4c2e-9d6e-0a1b2c3d4e5f";
  const launch = launchOf({
    harness: "claude",
    sessionId: id,
    label: "L",
    cwd: "/c",
    model: "opus",
    effort: "high",
  });
  expect(launch.command).toBe("sh");
  expect(launch.args.slice(2)).toEqual(["claude", id, "--model", "opus", "--effort", "high"]);
  // A level claude does not accept is not passed. The message to start on is the prompt argument,
  // as text only, after `--` so a leading `-` is not a flag.
  expect(
    launchOf({
      harness: "claude",
      sessionId: id,
      label: "L",
      cwd: "/c",
      effort: "off",
      prompt: "-v\r\nthen\u001b[2J",
    }).args.slice(2),
  ).toEqual(["claude", id, "--", "-v\nthen[2J"]);
});

test("claude's launch script resumes first, and makes the session only when that fails", async () => {
  const { args } = launchOf({ harness: "claude", sessionId: "u-1", label: "L", cwd: "/c", prompt: "go" });
  const run = async (resumeFails: boolean): Promise<string> => {
    // A stand-in claude that records its arguments, and fails `--resume` when asked to.
    const fake = `claude() { printf '%s|' "$@"; echo; [ "$1" = --resume ] && [ ${resumeFails ? 1 : 0} = 1 ] && return 1; return 0; }; `;
    const proc = Bun.spawn(["sh", "-c", fake + args[1]!.replace("exec ", ""), ...args.slice(2)], {
      stdout: "pipe",
    });
    return new Response(proc.stdout).text();
  };
  expect(await run(false)).toBe("--resume|u-1|--|go|\n");
  expect(await run(true)).toBe("--resume|u-1|--|go|\n--session-id|u-1|--|go|\n");
});

test("a typed turn clears the input line, pastes the message as text, then submits it", () => {
  expect(typedTurn("Review it.\nThen /help and @file.")).toEqual({
    paste: "\u0015\u001b[200~Review it.\nThen /help and @file.\u001b[201~",
    submit: "\r",
  });
  // Nothing in a message can end the paste early or drive the terminal; newlines and tabs stay.
  expect(typedTurn("a\r\nb\u001b[201~c\td\u0007").paste).toBe("\u0015\u001b[200~a\nb[201~c\td\u001b[201~");
});

test("an opencode session that cannot be made ends the launch with opencode's own reason", async () => {
  const bin = await mkdtemp(join(tmpdir(), "opencode-launch-test-"));
  try {
    // As opencode 2.4.5 answers: the status on stderr, the reason on stdout.
    await writeFile(
      join(bin, "opencode"),
      `#!/bin/sh\n[ "$1" = api ] || { echo opened; exit 0; }\necho 'HTTP 400' >&2; echo '{"message":"a \\n reason"}'; exit 3\n`,
    );
    await chmod(join(bin, "opencode"), 0o755);
    const launch = launchOf({ harness: "opencode", sessionId: "ses_1", label: "It's", cwd: "/c" });
    const ran = Bun.spawnSync([launch.command, ...launch.args], {
      env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
    expect(ran.exitCode).toBe(3);
    expect(ran.stderr.toString()).toContain("reason");
    expect(ran.stdout.toString()).toBe("");
  } finally {
    await rm(bin, { recursive: true, force: true });
  }
});

test("a prompted opencode window opens a session made with its model, and its prompt is the plugin's", async () => {
  const launch = (model: string | undefined, submittedBy: "plugin" | "opencode"): readonly string[] => {
    const { command, args } = opencodeWindowLaunch({
      sessionId: "ses_w",
      cwd: "/c",
      ...(model === undefined ? {} : { model }),
      prompt: "-fix\r\nit\u001b[2J",
      submittedBy,
    });
    return [command, ...args];
  };
  expect(JSON.parse(launch("zai/glm-5.3#high", "plugin")[5] ?? "")).toEqual({
    id: "ses_w",
    model: { providerID: "zai", id: "glm-5.3", variant: "high" },
    location: { directory: "/c" },
  });
  // A name without a provider names no opencode model: the session is opencode's default.
  expect(JSON.parse(launch("glm-5.3", "plugin")[5] ?? "")).toEqual({
    id: "ses_w",
    location: { directory: "/c" },
  });
  const bin = await mkdtemp(join(tmpdir(), "opencode-launch-test-"));
  try {
    // A stand-in opencode that records how it was opened, and the plugin's variables.
    await writeFile(
      join(bin, "opencode"),
      `#!/bin/sh\nprintf '%s|' "$@" "session=$CORVI_OPENCODE_SESSION_ID" "first=$CORVI_OPENCODE_FIRST_PROMPT"; echo\n`,
    );
    await chmod(join(bin, "opencode"), 0o755);
    const run = (submittedBy: "plugin" | "opencode"): string => {
      const ran = Bun.spawnSync([...launch(undefined, submittedBy)], {
        env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
      });
      expect(ran.exitCode).toBe(0);
      return ran.stdout.toString();
    };
    expect(run("plugin")).toBe("--standalone|--session|ses_w|session=ses_w|first=-fix\nit[2J|\n");
    // Without the plugin, opencode submits it, and nothing names the session to a relay.
    expect(run("opencode")).toBe("--standalone|--session|ses_w|--prompt|-fix\nit[2J|session=|first=|\n");
  } finally {
    await rm(bin, { recursive: true, force: true });
  }
});
