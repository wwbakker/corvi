import { expect, test } from "bun:test";

import { claude } from "../src/node/index.ts";

const startOf = claude.subagent.launch;

test("claude resumes its session, or makes it, with its model, effort and first message", () => {
  const id = "7d0c6a51-1111-4c2e-9d6e-0a1b2c3d4e5f";
  const launch = startOf({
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
    startOf({
      sessionId: id,
      label: "L",
      cwd: "/c",
      effort: "off",
      prompt: "-v\r\nthen\u001b[2J",
    }).args.slice(2),
  ).toEqual(["claude", id, "--", "-v\nthen[2J"]);
});

test("claude's launch script resumes first, and makes the session only when that fails", async () => {
  const { args } = startOf({
    sessionId: "u-1",
    label: "L",
    cwd: "/c",
    prompt: "go",
  });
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
