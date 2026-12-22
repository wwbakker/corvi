import { expect, test } from "bun:test";

import { containerCommand, containerMounts, containerVariables } from "../src/container.ts";

/**
 * What a session in a container is given: the mounts, the variables and the command. Nothing of
 * the home directory is in it unless it was named.
 */
const input = {
  home: "/home/ada",
  sessionHome: "/state/containers/w-1/home",
  sessionDir: "/state/containers/w-1",
  writable: ["/home/ada/changes/fix", "/home/ada/.claude", "/home/ada/.claude.json"],
  readOnly: ["/opt/corvi", "/state/harness/claude-default", "/state/skills/w-1"],
  declared: [],
};

test("the home is the session's own empty directory, and only what was named is mounted in it", () => {
  const mounts = containerMounts(input);
  // The home itself is never the user's.
  expect(mounts.filter((mount) => mount.target === "/home/ada")).toEqual([
    { source: "/state/containers/w-1/home", target: "/home/ada" },
  ]);
  expect(mounts.some((mount) => mount.source === "/home/ada")).toBe(false);
  // Everything else keeps its own path, so a variable that names one means the same inside.
  for (const mount of mounts.slice(1)) expect(mount.source).toBe(mount.target);
  const paths = (readOnly: boolean): string[] =>
    mounts.filter((mount) => (mount.readOnly === true) === readOnly).map((mount) => mount.target);
  expect(paths(false).sort()).toEqual([
    "/home/ada",
    "/home/ada/.claude",
    "/home/ada/.claude.json",
    "/home/ada/changes/fix",
    "/state/containers/w-1",
  ]);
  expect(paths(true).sort()).toEqual(["/opt/corvi", "/state/harness/claude-default", "/state/skills/w-1"]);
});

test("a directory comes before what is mounted inside it", () => {
  const mounts = containerMounts(input).map((mount) => mount.target);
  expect(mounts.indexOf("/home/ada")).toBeLessThan(mounts.indexOf("/home/ada/.claude"));
  expect(mounts.indexOf("/home/ada")).toBeLessThan(mounts.indexOf("/home/ada/changes/fix"));
});

test("a path inside one already mounted is not mounted again, unless it needs more than that one gives", () => {
  const mounts = containerMounts({
    ...input,
    writable: ["/home/ada/changes/fix", "/home/ada/changes/fix/agents/reviewer", "/opt/corvi/log"],
    readOnly: ["/opt/corvi", "/home/ada/changes/fix/skills"],
  });
  const targets = mounts.map((mount) => mount.target);
  expect(targets).not.toContain("/home/ada/changes/fix/agents/reviewer");
  expect(targets).not.toContain("/home/ada/changes/fix/skills");
  // Read and write inside a read-only one is stated.
  expect(mounts).toContainEqual({ source: "/opt/corvi/log", target: "/opt/corvi/log" });
  expect(mounts).toContainEqual({ source: "/opt/corvi", target: "/opt/corvi", readOnly: true });
});

test("what a profile declares is mounted where it says, and wins its target", () => {
  const mounts = containerMounts({
    ...input,
    declared: [
      { source: "/home/ada/.cache/npm", target: "/cache", readOnly: true },
      { source: "/home/ada/.gitconfig", target: "/home/ada/.gitconfig", readOnly: true },
      { source: "/srv/other-corvi", target: "/opt/corvi" },
    ],
  });
  expect(mounts).toContainEqual({ source: "/home/ada/.cache/npm", target: "/cache", readOnly: true });
  expect(mounts).toContainEqual({
    source: "/home/ada/.gitconfig",
    target: "/home/ada/.gitconfig",
    readOnly: true,
  });
  expect(mounts.filter((mount) => mount.target === "/opt/corvi")).toEqual([
    { source: "/srv/other-corvi", target: "/opt/corvi" },
  ]);
});

test("the variables are Corvi's and the profile's, never the worker's own", () => {
  const variables = containerVariables({
    set: {
      CORVI_CHANGE_DIR: "/home/ada/changes/fix",
      PATH: "/usr/local/bin:/home/ada/bin",
      SHELL: "/usr/bin/zsh",
      SSH_AUTH_SOCK: "/run/user/1000/ssh",
      HOME: "/somewhere/else",
      NPM_TOKEN: "pane",
    },
    profile: { NPM_TOKEN: "profile", NODE_ENV: "test" },
    home: "/home/ada",
    api: { variable: "CORVI_URL", address: "unix:/state/containers/w-1/api.sock" },
    terminal: "xterm-ghostty",
  });
  expect(variables).toEqual({
    TERM: "xterm-ghostty",
    CORVI_CHANGE_DIR: "/home/ada/changes/fix",
    NPM_TOKEN: "profile",
    NODE_ENV: "test",
    HOME: "/home/ada",
    CORVI_URL: "unix:/state/containers/w-1/api.sock",
  });
  // No address yet, no variable; no terminal named, a plain one.
  expect(containerVariables({ set: {}, profile: {}, home: "/home/ada" })).toEqual({
    TERM: "xterm-256color",
    HOME: "/home/ada",
  });
});

test("the command puts Corvi's command line before the image's PATH and runs the image's own shell", async () => {
  const command = containerCommand({
    cliDir: "/opt/corvi/apps/cli-and-mcp/bin",
    shell: "/no/such/shell",
    command: ["/no/such/shell", "-c", 'echo "$0 $PATH"'],
  });
  expect(command.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
  expect(command.slice(3)).toEqual([
    "corvi-session",
    "/opt/corvi/apps/cli-and-mcp/bin",
    "/no/such/shell",
    "/no/such/shell",
    "-c",
    'echo "$0 $PATH"',
  ]);
  const run = async (argv: string[]): Promise<string> => {
    const child = Bun.spawn(argv, { env: { PATH: "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" });
    return (await new Response(child.stdout).text()).trim();
  };
  // The worker's shell is not in the image: the image's own runs the same command.
  const said = await run(command);
  expect(said).toMatch(/^\S*(bash|sh) \/opt\/corvi\/apps\/cli-and-mcp\/bin:\/usr\/bin:\/bin$/);
  // One by another path than this machine's (`/bin/zsh` on a Mac) is still the user's shell.
  const elsewhere = await run(
    containerCommand({ cliDir: "/opt/x", shell: "/no/such/sh", command: ["/no/such/sh", "-c", "echo $0"] }),
  );
  expect(elsewhere).toMatch(/\/sh$/);
  // Any other program is run as it was named, missing or not: nothing is swapped for an agent.
  const other = await run(
    containerCommand({ cliDir: "/opt/x", shell: "/no/such/shell", command: ["/bin/echo", "as", "named"] }),
  );
  expect(other).toBe("as named");
});
