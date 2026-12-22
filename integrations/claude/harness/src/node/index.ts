/** Claude Code (`claude`): flags only, Corvi's plugin from the pane's environment, and trust written
 * into its configuration before it opens on a directory.
 *
 * A subagent's session takes a UUID, and claude has no flag that resumes a session or makes it when
 * it is missing: `--resume` refuses one not yet made, `--session-id` one already in use, and
 * `--continue` exits when the directory has none. So it runs `--resume`, and `--session-id` only
 * when that fails: a first start makes the session, a reopen resumes it, and a reopen after a crash
 * cannot fork a second one. Its turns are typed into the pane: it has hooks, no in-process API.
 *
 * Checked against claude 2.1.337: `--plugin-dir` (and `CLAUDE_CODE_PLUGIN_DIRS`) carries skills per
 * pane; `--disable-slash-commands` turns off every skill, Corvi's included, so it cannot hide only
 * its own. */
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Effect } from "effect";

import type { CopySessions, HarnessImplementation, PaneTools } from "@corvi/agents/harnesses";
import { pastable, shellWord, firstMessageWord, variablesSet } from "@corvi/agents/harnesses";
import { relocateSessionFiles } from "@corvi/agents/node";
import { claudeGlobalConfigFile } from "../trustModel.ts";
import {
  claudeProjectDirectoryName,
  claudeProjectDirectoryPrefix,
  claudeSessionCwd,
} from "../transcriptFormat.ts";
import { CLAUDE_CREDENTIALS, claudeLogin, claudeNotCarried } from "./away.ts";
import { CLAUDE_PLUGIN_DIRS_ENV, claudePluginDirs, corviSkillsPluginManifest } from "./plugin.ts";
import { claudeAccountEnvironment, trustClaudeDirectory } from "./trust.ts";
import {
  claudeProjectsRoot,
  claudeProjectsRoots,
  claudeTranscriptCopies,
  claudeTranscriptStore,
} from "./transcripts.ts";

/** The effort levels `claude --effort` accepts. Corvi's own vocabulary also has `off` and
 * `minimal`, which Claude Code ignores with a warning of its own, so they are reported on the
 * profile and the flag is left out. */
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

const isClaudeEffort = (effort: string): boolean => (CLAUDE_EFFORTS as readonly string[]).includes(effort);

/** The shell script a claude subagent runs, given the session id and then claude's other
 * arguments: resume the session, or make it when there is none to resume. A resumed session that
 * later exits with a failure makes nothing: its id is in use, and `--session-id` refuses it. */
const CLAUDE_RESUME_OR_START =
  'id=$1; shift; claude --resume "$id" "$@" || exec claude --session-id "$id" "$@"';

/** The UUID a claude subagent's session is pinned to, which claude requires: the SHA-1 of a name
 * made from the change and the subagent, with the version and variant bits set so it reads as a
 * UUID (not an RFC 4122 namespace UUID), so every start of the same subagent names the same
 * session without storing it. */
const claudeSessionId = (changeId: string, subagentId: string): string => {
  const hash = createHash("sha1").update(`corvi-subagent\0${changeId}\0${subagentId}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** Claude Code's own tool for asking the user, which blocks the turn until they answer. */
const CLAUDE_QUESTION_TOOL = "AskUserQuestion";

/** Claude Code's own tools that start subagents. `Agent` covers its older name, `Task`, which is an
 * alias of it; `Workflow` runs several, and is offered only to some sessions (denying a tool that
 * is not there is no error). Checked against `claude` 2.1.337. */
const CLAUDE_SUBAGENT_TOOLS = ["Agent", "Workflow"];

/** The tools Claude starts without. Questions through Corvi: without its own question tool the agent
 * cannot stop to ask in the terminal, which is the point. Delegation to Corvi's subagents or to
 * none: without its own. */
const claudeDisallowedTools = ({ questions, ownSubagents }: PaneTools): readonly string[] => [
  ...(questions === "corvi" ? [CLAUDE_QUESTION_TOOL] : []),
  ...(ownSubagents ? [] : CLAUDE_SUBAGENT_TOOLS),
];

export const claude: HarnessImplementation = {
  id: "claude",
  label: "Claude Code",
  program: "claude",
  subagent: {
    sessionId: claudeSessionId,
    launch: (input) => ({
      command: "sh",
      args: [
        "-c",
        CLAUDE_RESUME_OR_START,
        "claude",
        input.sessionId,
        ...(input.model === undefined ? [] : ["--model", input.model]),
        // A level claude does not accept is a warning on the profile, and is not passed.
        ...(input.effort === undefined || !isClaudeEffort(input.effort) ? [] : ["--effort", input.effort]),
        // The message to start on, as the interactive session's first prompt. `--` so a message
        // that begins with `-` is not read as a flag.
        ...(input.prompt === undefined ? [] : ["--", pastable(input.prompt)]),
      ],
    }),
    // claude takes its effort only from the command line.
    pinsEffort: true,
  },
  windowCommand: ({ model, effort, tools, resumeSessionId, prompt }) => {
    const disallowed = claudeDisallowedTools(tools);
    return [
      "exec claude",
      ...(model === undefined ? [] : [`--model ${shellWord(model)}`]),
      // A level claude does not accept is a warning on the profile, and is not passed.
      ...(effort === undefined || !isClaudeEffort(effort) ? [] : [`--effort ${shellWord(effort)}`]),
      ...(disallowed.length === 0 ? [] : [`--disallowedTools ${disallowed.join(",")}`]),
      ...(resumeSessionId === undefined ? [] : [`--resume ${shellWord(resumeSessionId)}`]),
      // `--` so a message that begins with `-` is not read as a flag.
      ...(prompt === undefined ? [] : ["--", firstMessageWord(prompt)]),
    ].join(" ");
  },
  resume: "by-id",
  // Corvi's Claude Code plugin, for any `claude` started in the pane (its reporter and Corvi's MCP
  // server).
  // Corvi's skills for the pane come as a second plugin folder, so they are namespaced
  // (`corvi-skills:<name>`) and reach any `claude` in the pane.
  paneEnvironment: (env, pane) => ({
    [CLAUDE_PLUGIN_DIRS_ENV]: claudePluginDirs(env[CLAUDE_PLUGIN_DIRS_ENV], {
      ...(pane.skillsDir === undefined ? {} : { skillsDir: pane.skillsDir }),
    }),
  }),
  profileVariables: () => ({}),
  turns: "typed-into-pane",
  // Its global file is inside a configuration directory that is named, and beside the default one.
  stateOnMachine: (env, home) => ({
    paths: env.CLAUDE_CONFIG_DIR
      ? [env.CLAUDE_CONFIG_DIR]
      : [join(home, ".claude"), join(home, ".claude.json")],
    variables: variablesSet(env, ["CLAUDE_CONFIG_DIR"]),
  }),
  // The configuration of the account claude runs as here, in one directory there: its login, its
  // global file (which holds the account and what is trusted), the user's own settings, memory,
  // agents, commands, skills and rules. Its plugins stay: their records name this machine's paths.
  stateAway: (env, home) =>
    Effect.gen(function* () {
      const account = yield* claudeAccountEnvironment(env).pipe(
        Effect.catchTag("ClaudeAccountError", (error) =>
          Effect.sync(() => {
            console.error(`could not look up claude's account for its state: ${error.message}`);
            return env;
          }),
        ),
      );
      const config = account.CLAUDE_CONFIG_DIR || join(home, ".claude");
      const move: CopySessions = ({ from, to }) =>
        relocateSessionFiles({
          from,
          to,
          prefixOf: claudeProjectDirectoryPrefix,
          folderOf: claudeProjectDirectoryName,
          cwdOf: claudeSessionCwd,
          extension: ".jsonl",
          // What claude learned in the directory, which it reads at the start of a session there.
          beside: "memory",
        });
      return {
        carried: [
          { from: claudeGlobalConfigFile(account, home), as: ".claude.json" },
          claudeLogin(config, process.platform),
          ...["settings.json", "CLAUDE.md", "agents", "commands", "skills", "rules"].map((name) => ({
            from: join(config, name),
            as: name,
          })),
        ],
        variables: (dir) => ({ CLAUDE_CONFIG_DIR: dir }),
        credentials: CLAUDE_CREDENTIALS,
        sessions: { kind: "files", root: join(config, "projects"), as: "projects", go: move, back: move },
        notCarried: yield* Effect.promise(() =>
          claudeNotCarried(config, claudeGlobalConfigFile(account, home), home),
        ),
      };
    }),
  // Asked with the environment a pane's claude gets, as the trust for its directory is.
  transcripts: {
    copies: claudeTranscriptCopies,
    store: (env, home) =>
      Effect.map(
        claudeProjectsRoots(env, home).pipe(
          Effect.catchTag("ClaudeAccountError", (error) =>
            Effect.sync(() => {
              console.error(`could not look up claude's account for its transcripts: ${error.message}`);
              return [claudeProjectsRoot(env, home)];
            }),
          ),
        ),
        claudeTranscriptStore,
      ),
  },
  profile: { program: "claude", sections: false, instructions: false, efforts: CLAUDE_EFFORTS },
  builtinProfiles: fileURLToPath(new URL("../../profiles/", import.meta.url)),
  takesModel: true,
  // Trust the directory in the configuration of the account that claude will run as. When that
  // account cannot be looked up, the failure is logged and the environment's own configuration is
  // trusted, as before accounts were looked up.
  trust: ({ root, directory, env, home, repositoriesThere }) =>
    Effect.gen(function* () {
      const accountEnv = yield* claudeAccountEnvironment(env).pipe(
        Effect.catchTag("ClaudeAccountError", (error) =>
          Effect.sync(() => {
            console.error(`could not look up claude's account for ${directory}: ${error.message}`);
            return env;
          }),
        ),
      );
      return yield* trustClaudeDirectory({
        changesRoot: root,
        directory,
        env: accountEnv,
        home,
        ...(repositoriesThere === undefined ? {} : { repositoriesThere }),
      });
    }).pipe(
      Effect.asVoid,
      Effect.catchTag("ClaudeTrustError", (error) =>
        Effect.sync(() => console.error(`could not trust ${directory} for claude: ${error.message}`)),
      ),
    ),
  skills: {
    canHideOwn: false,
    folderFiles: [corviSkillsPluginManifest],
    // Its user skills (in its configuration directory) and a project's.
    ownFolders: {
      machine: (env, home) => [join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "skills")],
      checkout: [".claude/skills"],
    },
  },
};

/* What the plugin's tests and the integration tests that run Claude Code itself work with: where
 * Corvi's plugin is, and the configuration file the test environment must isolate. */
export { corviClaudePluginDir } from "./plugin.ts";
export { claudeGlobalConfigFile } from "../trustModel.ts";
