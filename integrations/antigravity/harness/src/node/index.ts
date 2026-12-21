/** Antigravity's CLI (`agy`): flags, the pane's directory trusted for the session, and Corvi's plugin
 * (reporter hooks, subagent relay, Corvi's MCP server) linked into its plugin folder.
 *
 * agy cannot be given a session id — `--conversation` only resumes one that exists — so a subagent
 * runs `--continue`: the latest conversation of its working directory, a new one the first time.
 * The subagent's directory holds its conversation and nothing else's, which is what makes that its
 * own. A window cannot resume a session by id at all. Its turns are typed into the pane: it has
 * hooks, no in-process API.
 *
 * It takes no skills of Corvi's (`skills` is left out, so a profile's skills section is a
 * warning): agy 1.5.25 finds skills in `.agents/skills`, `.gemini/config/skills`, `.claude/skills`
 * and installed plugins, none of them per pane. Its `--settings` takes `settings.json` keys for one
 * session, and its binary has an `extraSkillsPaths` field, but only in its internal protocol:
 * neither gives one pane its skills or hides agy's own. */
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { Effect } from "effect";

import type { HarnessImplementation } from "@corvi/agents/harnesses";
import { firstMessageWord, pastable, shellWord } from "@corvi/agents/harnesses";

/** The effort levels `agy --effort` accepts. Like Claude's, Corvi's `off` and `minimal` are reported
 * on the profile and the flag is left out. */
const ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

const isAntigravityEffort = (effort: string): boolean =>
  (ANTIGRAVITY_EFFORTS as readonly string[]).includes(effort);

/** What an `agy` Corvi starts runs with, besides the profile's model and effort.
 *
 * `--settings` holds settings for this session only, never saved. It trusts exactly the pane's
 * directory: agy asks "Do you trust the contents of this project?" for every directory not in
 * `trustedWorkspaces`, the list matches exact paths (a trusted parent does not cover a change's
 * directories), and every change is a new directory. (claude has no such flag; its trust is written
 * into its configuration instead, by `@corvi/claude-harness`.) `--settings` cannot carry hooks or MCP
 * servers (agy refuses unknown keys), which is why Corvi's reporter and tools come from the plugin
 * `bun run extension:install:antigravity` links into `~/.gemini/config/plugins/corvi`. */
const antigravityArgs = (input: {
  readonly cwd: string;
  readonly model?: string;
  readonly effort?: string;
}): readonly string[] => [
  "--settings",
  JSON.stringify({ trustedWorkspaces: [input.cwd] }),
  ...(input.model === undefined ? [] : ["--model", input.model]),
  // A level agy does not accept is a warning on the profile, and is not passed.
  ...(input.effort === undefined || !isAntigravityEffort(input.effort) ? [] : ["--effort", input.effort]),
];

export const antigravity: HarnessImplementation = {
  id: "antigravity",
  label: "Antigravity",
  program: "agy",
  subagent: {
    // agy pins nothing: the subagent's directory decides its conversation.
    sessionId: (_changeId, subagentId) => subagentId,
    launch: (input) => ({
      command: "agy",
      args: [
        ...antigravityArgs({
          cwd: input.cwd,
          ...(input.model === undefined ? {} : { model: input.model }),
          ...(input.effort === undefined ? {} : { effort: input.effort }),
        }),
        // The subagent's directory holds its conversation and nothing else's: the latest one there
        // is its own, and the first start begins it.
        "--continue",
        // Run the message first, then stay interactive in the same conversation.
        ...(input.prompt === undefined ? [] : ["-i", pastable(input.prompt)]),
      ],
    }),
    // agy takes its effort only from the command line.
    pinsEffort: true,
  },
  windowCommand: ({ directory, model, effort, prompt }) =>
    [
      "exec agy",
      ...antigravityArgs({
        cwd: directory,
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
      }).map(shellWord),
      // agy cannot resume by id: a resume is never asked of it (the session list has none of its).
      ...(prompt === undefined ? [] : ["-i", firstMessageWord(prompt)]),
    ].join(" "),
  resume: "none",
  paneEnvironment: () => ({}),
  profileVariables: () => ({}),
  turns: "typed-into-pane",
  stateOnMachine: (_env, home) => ({ paths: [join(home, ".gemini")], variables: {} }),
  // Its state is found from the home directory alone: no variable points it elsewhere.
  stateAway: () => Effect.succeed("none"),
  transcripts: "none",
  globalExtension: {
    name: "antigravity",
    label: "Antigravity plugin",
    installedName: "corvi",
    target: "directory",
    requiredFiles: ["plugin.json", "hooks.json"],
    dirVariable: "ANTIGRAVITY_PLUGIN_DIR",
    defaultDir: (home) => join(home, ".gemini", "config", "plugins"),
  },
  profile: { program: "agy", sections: false, instructions: false, efforts: ANTIGRAVITY_EFFORTS },
  builtinProfiles: fileURLToPath(new URL("../../profiles/", import.meta.url)),
  takesModel: true,
};
