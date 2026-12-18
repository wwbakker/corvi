import { expect, test } from "bun:test";
import { chmod, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";

import { opencode } from "../src/node/index.ts";
import { opencodeWindowLaunch } from "../src/launch.ts";

const startOf = opencode.subagent.launch;

test("an opencode session is made with its model, then opened, without a thinking level", () => {
  const launch = (model?: string): { readonly command: string; readonly args: readonly string[] } =>
    startOf({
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

test("an opencode session that cannot be made ends the launch with opencode's own reason", async () => {
  const bin = await testTempDir("opencode-launch");
  try {
    // As opencode 2.4.5 answers: the status on stderr, the reason on stdout.
    await writeFile(
      join(bin, "opencode"),
      `#!/bin/sh\n[ "$1" = api ] || { echo opened; exit 0; }\necho 'HTTP 400' >&2; echo '{"message":"a \\n reason"}'; exit 3\n`,
    );
    await chmod(join(bin, "opencode"), 0o755);
    const launch = startOf({
      sessionId: "ses_1",
      label: "It's",
      cwd: "/c",
    });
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
  const bin = await testTempDir("opencode-launch");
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
