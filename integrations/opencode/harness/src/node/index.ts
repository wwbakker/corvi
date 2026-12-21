/** opencode: a private server per pane, Corvi's MCP server and model in its inline config layer
 * (`OPENCODE_CONFIG_CONTENT`), and Corvi's plugin (the reporter and the subagent relay) linked into
 * its plugin folder.
 *
 * A subagent's session takes a `ses_…` id, and is made first, with the model, through its API, then
 * opened with `--session` (as a prompted window's is, `opencodeWindowLaunch`); `effort` is ignored
 * there: opencode has no thinking level apart from a model's variant.
 *
 * Skills, from opencode's documentation for 2.4.5 (opencode.ai/docs/skills, /docs/permissions): a
 * `skills` array in a config layer adds skill folders, and arrays from every layer are combined, so
 * the pane's `OPENCODE_CONFIG_CONTENT` carries skills per pane; opencode follows the folder's links
 * (`tests/integration/app/opencodeSkills.test.ts`, against the installed one). Skill permission rules (`{ action:
 * "skill", resource, effect }`, the last match wins) can deny `*` and allow the pane's own, and a
 * denied skill is hidden from the model, so it can hide its own. The pane's skills folder goes
 * into `skills` (`opencodeConfigContent`) and a profile's skills section into the permission rules
 * (`opencodeSkillRules`). */
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { Effect } from "effect";

import type { HarnessImplementation } from "@corvi/agents/harnesses";
import { firstMessageWord, shellWord, variablesSet } from "@corvi/agents/harnesses";
import type { HarnessLaunch } from "@corvi/agents/harnesses";
import {
  OPENCODE_PANE_FLAGS,
  opencodeCreateAndOpen,
  opencodeModel,
  opencodeWindowLaunch,
} from "../launch.ts";
import {
  OPENCODE_CONFIG_CONTENT_ENV,
  opencodeConfigContent,
  opencodeModelEnvironment,
  opencodeSkillRules,
  opencodeSkillsEnvironment,
} from "./config.ts";
import { ownSkillsOf } from "@corvi/agents/skills";
import { opencodeIfUsed, opencodeTranscriptCopies, opencodeTranscriptStore } from "./transcripts.ts";

/** The id an opencode subagent's session is pinned to: opencode accepts only ids that start with
 * `ses`, and keeps the sessions of every change in one database, so the change is part of it. */
const opencodeSessionId = (changeId: string, subagentId: string): string =>
  `ses_${createHash("sha256").update(`corvi-subagent\0${changeId}\0${subagentId}`).digest("hex").slice(0, 32)}`;

/** A new opencode session id, in the form opencode takes: `ses_` and 32 hex digits. */
const newOpencodeSessionId = (): string => `ses_${randomBytes(16).toString("hex")}`;

export const opencode: HarnessImplementation = {
  id: "opencode",
  label: "opencode",
  program: "opencode",
  subagent: {
    sessionId: opencodeSessionId,
    launch: (input): HarnessLaunch => ({
      command: "sh",
      args: [
        "-c",
        opencodeCreateAndOpen("subagent"),
        "opencode",
        input.sessionId,
        // opencode has no thinking level apart from a model's variant; `effort` is not passed.
        JSON.stringify({
          id: input.sessionId,
          title: input.label,
          ...opencodeModel(input.model),
          location: { directory: input.cwd },
        }),
      ],
    }),
    pinsEffort: false,
  },
  windowCommand: ({ directory, model, prompt, resumeSessionId, newSession }) => {
    if (prompt !== undefined && resumeSessionId === undefined && newSession !== undefined) {
      const pinned = opencodeWindowLaunch({
        sessionId: newSession.id,
        cwd: directory,
        ...(model === undefined ? {} : { model }),
        prompt,
        submittedBy: newSession.extensionInstalled ? "plugin" : "opencode",
      });
      return `exec ${[pinned.command, ...pinned.args].map(shellWord).join(" ")}`;
    }
    return [
      "exec opencode",
      ...OPENCODE_PANE_FLAGS,
      ...(resumeSessionId === undefined ? [] : [`--session ${shellWord(resumeSessionId)}`]),
      ...(prompt === undefined ? [] : ["--prompt", firstMessageWord(prompt)]),
    ].join(" ");
  },
  resume: "by-id",
  newSessionId: newOpencodeSessionId,
  paneEnvironment: (env, pane) => {
    const content = opencodeConfigContent(env[OPENCODE_CONFIG_CONTENT_ENV], pane.mcpEnvironment, {
      ownSubagents: pane.ownSubagents,
      ...(pane.skillsDir === undefined ? {} : { skillsDir: pane.skillsDir }),
    });
    return {
      // What opencode gives its shell tool: a Corvi started from one would pass it on, and Corvi's
      // opencode plugin takes a pane that has it for a nested opencode and stays silent.
      OPENCODE_SESSION_ID: undefined,
      // Corvi's MCP server (`corvi mcp`), for any `opencode` started in this pane, and opencode kept
      // from its own subagents where the change's workflow delegates elsewhere.
      ...(content === undefined ? {} : { [OPENCODE_CONFIG_CONTENT_ENV]: content }),
    };
  },
  // opencode 2's interactive command has no model flag: the model is a config layer. Its own skills
  // are hidden by skill permission rules, in the same layer.
  profileVariables: (fields, serverEnv, { corviSkills }) => {
    const withModel =
      fields.model === undefined
        ? {}
        : opencodeModelEnvironment(serverEnv[OPENCODE_CONFIG_CONTENT_ENV], fields.model);
    const rules = opencodeSkillRules(ownSkillsOf(fields.skills, corviSkills), corviSkills);
    const withSkills = opencodeSkillsEnvironment(
      withModel[OPENCODE_CONFIG_CONTENT_ENV] ?? serverEnv[OPENCODE_CONFIG_CONTENT_ENV],
      rules,
    );
    return { ...withModel, ...withSkills };
  },
  turns: "relay",
  // Its configuration, its data (the login and the sessions) and its state, each where XDG says.
  stateOnMachine: (env, home) => ({
    paths: [
      join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode"),
      join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode"),
      join(env.XDG_STATE_HOME || join(home, ".local", "state"), "opencode"),
      ...(env.OPENCODE_DB ? [env.OPENCODE_DB] : []),
    ],
    variables: variablesSet(env, ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "OPENCODE_DB"]),
  }),
  // Found through XDG's variables, which every program of the pane reads, and its sessions are one
  // database for every directory.
  stateAway: () => Effect.succeed("none"),
  transcripts: {
    copies: opencodeTranscriptCopies,
    store: (env, home) =>
      Effect.map(opencodeIfUsed(env, home), (cli) =>
        cli === undefined ? undefined : opencodeTranscriptStore(cli),
      ),
  },
  globalExtension: {
    name: "opencode",
    label: "opencode plugin",
    installedName: "corvi.ts",
    target: "file",
    requiredFiles: [],
    dirVariable: "OPENCODE_PLUGIN_DIR",
    defaultDir: (home) => join(home, ".config", "opencode", "plugin"),
  },
  profile: { program: "opencode", sections: false, instructions: false, efforts: "none" },
  builtinProfiles: fileURLToPath(new URL("../../profiles/", import.meta.url)),
  takesModel: true,
  skills: { canHideOwn: true },
};

/* For the server's isolation test: opencode's database, which the test environment must keep in
 * the run's own tree. */
export { opencodeDatabase } from "./transcripts.ts";
