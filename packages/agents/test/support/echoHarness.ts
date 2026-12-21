/** A harness made only for tests: everything Corvi needs to run one, in one object, with a program
 * that prints what it is given. It is the proof that adding a harness is adding its implementation
 * to a registry, and nothing else. */
import type { HarnessImplementation } from "../../src/harnesses/index.ts";
import { Effect } from "effect";
import { shellWord } from "../../src/harnesses/index.ts";

export const echo: HarnessImplementation = {
  id: "echo",
  label: "Echo",
  program: "echo-harness",
  subagent: {
    sessionId: (changeId, subagentId) => `${changeId}-${subagentId}`,
    launch: ({ sessionId, prompt }) => ({
      command: "echo-harness",
      args: ["--session", sessionId, ...(prompt === undefined ? [] : [prompt])],
    }),
    pinsEffort: false,
  },
  windowCommand: ({ resumeSessionId, prompt }) =>
    [
      "exec echo-harness",
      ...(resumeSessionId === undefined ? [] : ["--session", shellWord(resumeSessionId)]),
      ...(prompt === undefined ? [] : [shellWord(prompt)]),
    ].join(" "),
  resume: "by-id",
  paneEnvironment: () => ({ ECHO_HARNESS_PANE: "1" }),
  profileVariables: (fields): Readonly<Record<string, string>> =>
    fields.model === undefined ? {} : { ECHO_HARNESS_MODEL: fields.model },
  turns: "typed-into-pane",
  stateOnMachine: (_env, home) => ({ paths: [`${home}/.echo`], variables: {} }),
  stateAway: () => Effect.succeed("none"),
  transcripts: "none",
  profile: { program: "echo-harness", sections: false, instructions: false, efforts: ["loud", "quiet"] },
  takesModel: true,
  // Its profiles are written by each test that needs one.
  builtinProfiles: "/nonexistent/echo-profiles",
};
