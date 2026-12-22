/** pi: the harness whose whole environment Corvi generates from the profile (an agent directory,
 * `PI_CODING_AGENT_DIR`), and the default.
 *
 * A subagent's session is pinned with `--session-id` (the exact project session id, created if
 * missing) and takes `--model` / `--thinking`. Its turns come from Corvi's extension inside pi
 * (`integrations/pi`), which every generated environment loads from the running checkout. Checked
 * against pi 1.8.0: `--skill <path>` loads a skill per run and `--no-skills` turns off its own. */
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Effect } from "effect";

import type { HarnessImplementation } from "@corvi/agents/harnesses";
import { firstMessageWord, shellWord, variablesSet } from "@corvi/agents/harnesses";
import { generateEnvironment, homeSkillsDir, previewEnvironment } from "./environment.ts";
import { piStateAway } from "./away.ts";
import { piSessionRoots, piTranscriptCopies, piTranscriptStore } from "./transcripts.ts";

/** The variable pi reads its agent directory from. */
const PI_AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

export const pi: HarnessImplementation = {
  id: "pi",
  label: "pi",
  program: "pi",
  subagent: {
    sessionId: (_changeId, subagentId) => subagentId,
    launch: (input) => ({
      command: "pi",
      args: [
        "--session-id",
        input.sessionId,
        "--name",
        input.label,
        ...(input.model === undefined ? [] : ["--model", input.model]),
        ...(input.effort === undefined ? [] : ["--thinking", input.effort]),
      ],
    }),
    // pi's effort reaches it through the generated environment.
    pinsEffort: false,
  },
  windowCommand: ({ prompt, resumeSessionId }) =>
    [
      "exec pi",
      ...(resumeSessionId === undefined ? [] : [`--session ${shellWord(resumeSessionId)}`]),
      // `--` so a message that begins with `-` is not read as a flag.
      ...(prompt === undefined ? [] : ["--", firstMessageWord(prompt)]),
    ].join(" "),
  resume: "by-id",
  paneEnvironment: (env) => ({
    // The pane draws kitty graphics (as well as iTerm2 images and SIXEL), and pi cannot tell by
    // itself; kitty is the one pi's fullscreen mode draws. A value already chosen (a harness
    // profile, the user) stands.
    PI_IMAGE_PROTOCOL: env.PI_IMAGE_PROTOCOL ?? "kitty",
  }),
  profileVariables: () => ({}),
  generatedEnvironment: {
    generate: generateEnvironment,
    preview: (options) => Effect.map(previewEnvironment(options), ({ dir, view }) => ({ dir, view })),
    variables: (dir) => ({ [PI_AGENT_DIR_ENV]: dir }),
  },
  turns: "relay",
  // The base agent directory: a generated one is links into it.
  stateOnMachine: (env, home) => ({
    paths: [env[PI_AGENT_DIR_ENV] || join(home, ".pi", "agent")],
    variables: variablesSet(env, [PI_AGENT_DIR_ENV]),
  }),
  // The base agent directory without what is built for this machine; a pane's generated one is
  // made anew for the other machine, leading into it.
  stateAway: (env, home) =>
    piStateAway(env, home, {
      agentDir: env[PI_AGENT_DIR_ENV] || join(home, ".pi", "agent"),
      sharedSkills: homeSkillsDir(home),
    }),
  transcripts: {
    copies: piTranscriptCopies,
    store: (env, home) => Effect.map(piSessionRoots(env, home), piTranscriptStore),
  },
  profile: { program: "pi", sections: true, instructions: true, efforts: "any" },
  builtinProfiles: fileURLToPath(new URL("../../profiles/", import.meta.url)),
  takesModel: true,
  skills: {
    canHideOwn: true,
    // Its agent directory's skills, and the ones every agent shares, which pi reads too.
    ownFolders: {
      machine: (env, home) => [
        join(env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), "skills"),
        homeSkillsDir(home),
      ],
      checkout: [],
    },
  },
};

/* What the server's tests and the integration tests that run pi itself work with: where Corvi's
 * extension is, and where pi keeps its sessions (the test environment must isolate them). */
export { corviExtensionDir } from "./environment.ts";
export { piSessionRoots } from "./transcripts.ts";
