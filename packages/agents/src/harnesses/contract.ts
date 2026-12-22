/** The one contract for everything Corvi does with a harness: the program a pane runs.
 *
 * Every harness Corvi knows is one `HarnessImplementation`, in its own integration
 * (`integrations/<harness>/harness`), and the server's registry (`harnessRegistry` over a list)
 * lists them. Nothing else names a harness (`bun run boundaries` checks it): code that needs one asks
 * the registry for it by id and calls what it declares.
 *
 * The required members are required keys. A harness that cannot do something says so in the value
 * (`resume: "none"`, `transcripts: "none"`, `efforts: "none"`) rather than by leaving the key out.
 * The optional members are what only some harnesses have: trust, a profile's instructions, an
 * environment generated from the profile, skills. This is not a plugin system: implementations are
 * compiled in, and the registry is a constant. */
import type { Effect } from "effect";

import type { HarnessProfileFields } from "../harnessProfileFields.ts";
import type {
  HarnessCatalog,
  HarnessProfileSupport,
  ResolvedHarnessProfile,
} from "../harnessProfileDiscovery.ts";
import type { HarnessSessionDto, TranscriptDto } from "@corvi/contracts/transcripts";
import type { TranscriptError } from "../transcripts.ts";
import type { EnvironmentGenerationError, EnvironmentView } from "../environmentGeneration.ts";
import type { GlobalExtension } from "./globalExtension.ts";
import type { CorviSkill } from "../skills.ts";

/** A program and its arguments, as a pty runs them. */
export type HarnessLaunch = {
  readonly command: string;
  readonly args: readonly string[];
};

/** What a subagent's launch is made from. */
export type SubagentLaunchInput = {
  /** The id the session is pinned to: `subagent.sessionId`'s answer. */
  readonly sessionId: string;
  readonly label: string;
  /** The window's working directory: the subagent's own directory. */
  readonly cwd: string;
  readonly model?: string;
  readonly effort?: string;
  /** The message to start on, for a harness whose turns are typed into its pane: a message typed
   * into a program that has only just started can be lost, so the first goes in at launch. */
  readonly prompt?: string;
};

/** Which of the program's own tools a pane keeps: its own question tool (`questions: "corvi"` asks
 * through Corvi instead) and its own subagents. */
export type PaneTools = {
  readonly questions: "corvi" | "harness";
  readonly ownSubagents: boolean;
};

/** What a harness window's command is made from. */
export type WindowCommandInput = {
  /** The window's working directory. */
  readonly directory: string;
  readonly model?: string;
  readonly effort?: string;
  /** The message the program starts on, on its command line. */
  readonly prompt?: string;
  readonly tools: PaneTools;
  /** A session to resume, for a harness with `resume: "by-id"`. */
  readonly resumeSessionId?: string;
  /** For a harness with `newSessionId`: the session a window that starts on a prompt is made and
   * opened in, and whether Corvi's global extension is installed to submit the prompt. */
  readonly newSession?: { readonly id: string; readonly extensionInstalled: boolean };
};

/** What every pane of a change knows about itself when its environment is made. */
export type PaneContext = {
  /** Whether the pane's program may use its own subagents (the change's workflow decides). */
  readonly ownSubagents: boolean;
  /** The variables Corvi's MCP server (`corvi mcp`) needs, for a harness that starts it itself. */
  readonly mcpEnvironment: Readonly<Record<string, string>>;
  /** Corvi's skills for the pane, when it gets any: a folder with `skills/<name>/SKILL.md`, and the
   * files each harness asked for beside it (`SkillsSupport.folderFiles`). A harness that takes
   * skills per pane points any of its programs started in the pane at it, by hand or not. */
  readonly skillsDir?: string;
};

/** What a profile's variables are made for, beside its fields. */
export type ProfileVariablesInput = {
  /** The names of Corvi's skills the pane gets, for a harness that hides its own skills by name. */
  readonly corviSkills: readonly string[];
};

/** Where a change's sessions are looked for: its directory as written and as resolved, and how a
 * session's directory reads relative to it. */
export type TranscriptScope = {
  /** The change's directory as written and once links are resolved. */
  readonly bases: readonly string[];
  /** The change's directory a session ran under, or undefined when it is not the change's. */
  readonly baseOf: (cwd: string) => string | undefined;
};

/** How a harness's copied sessions are read back from a change's `transcripts/<id>/`: needs no
 * store, so a copy stays readable on a machine where the harness is no longer used. */
export type TranscriptCopies = {
  /** What a copy's file name ends with (`.jsonl`). */
  readonly extension: string;
  /** A copy, read for display. */
  readonly parse: (text: string, meta: { readonly id: string; readonly where: string }) => TranscriptDto;
};

/** One harness's sessions, in its own store: copied when a change is archived, and offered to
 * resume. */
export type TranscriptStore = {
  /** Copy every session that ran in the change into `to/<id>/<where>/`. A note says why it could
   * not look (not installed, unreadable). */
  readonly collect: (input: {
    readonly from: string;
    readonly to: string;
    readonly scope: TranscriptScope;
  }) => Effect.Effect<{ readonly copied: number; readonly notes: readonly string[] }, TranscriptError>;
  /** The sessions that ran in the change and can be resumed. `whereOf` is undefined for one that
   * ran elsewhere or somewhere left out. */
  readonly sessions: (input: {
    readonly from: string;
    readonly scope: TranscriptScope;
    readonly whereOf: (cwd: string) => string | undefined;
  }) => Effect.Effect<readonly HarnessSessionDto[], TranscriptError>;
};

/** What a generated environment is made for. */
export type GenerateOptions = {
  readonly stateDir: string;
  /** The name its state is kept under: a change id, or the orchestrator's. */
  readonly changeId: string;
  readonly harnessProfile: ResolvedHarnessProfile;
  /** Where the profile's relative paths resolve from. */
  readonly scopeBase?: string;
  /** An explicit directory (a subagent's own); the profile's own directory otherwise. */
  readonly dir?: string;
  /** Every Corvi skill the pane could get (the workspace's and the change's checkouts'): the
   * profile's skills section picks from them (`selectCorviSkills`). */
  readonly corviSkills: readonly CorviSkill[];
};

/** A harness whose environment Corvi generates from the profile's sections (pi's agent directory):
 * written at every launch, previewed for the Harnesses page, and named to the pane. */
export type GeneratedEnvironmentSupport = {
  readonly generate: (
    options: GenerateOptions,
  ) => Effect.Effect<{ readonly dir: string; readonly view: EnvironmentView }, EnvironmentGenerationError>;
  /** The same plan, read without writing anything: the Harnesses page's view. */
  readonly preview: (
    options: GenerateOptions,
  ) => Effect.Effect<{ readonly dir: string; readonly view: EnvironmentView }, EnvironmentGenerationError>;
  /** The variables that point the program at a generated directory. */
  readonly variables: (dir: string) => Readonly<Record<string, string>>;
};

/** A harness that takes Corvi's skills per pane: from `PaneContext.skillsDir` in its
 * `paneEnvironment`, or, for one with a generated environment, from `GenerateOptions.corviSkills`.
 * `canHideOwn` says whether a profile's skills section can turn its own skills off (modes `corvi`
 * and `none`, `exclude`); checked against the program's version named in the implementation. A
 * harness without `skills` gets no Corvi skills, and a profile's skills section is a warning. */
export type SkillsSupport = {
  readonly canHideOwn: boolean;
  /** Files the program needs in the skills folder beside `skills/` to read it (a manifest), by
   * their path in it. */
  readonly folderFiles?: readonly SkillsFolderFile[];
  /** Where the program keeps skills of its own, which Corvi offers to copy in. */
  readonly ownFolders?: OwnSkillFolders;
};

export type SkillsFolderFile = { readonly path: string; readonly content: string };

/** A program's own state on a machine: see `HarnessImplementation.stateOnMachine`. */
export type MachineState = {
  readonly paths: readonly string[];
  readonly variables: Readonly<Record<string, string>>;
};

/** The variables of `env` among `names` that are set, for `MachineState.variables`. */
export const variablesSet = (
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[],
): Record<string, string> =>
  Object.fromEntries(
    names.flatMap((name) => {
      const value = env[name];
      return value === undefined || value === "" ? [] : [[name, value]];
    }),
  );

/** The variables programs that work with many providers take a key from, or where to send one.
 * What cloud platforms are signed in with (`AWS_…`, `GOOGLE_APPLICATION_CREDENTIALS`) is not among
 * them: the project's own programs need it. */
export const PROVIDER_CREDENTIALS: readonly string[] = [
  "AI_GATEWAY_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_OAUTH_TOKEN",
  "BASETEN_API_KEY",
  "CEREBRAS_API_KEY",
  "COPILOT_GITHUB_TOKEN",
  "FIREWORKS_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GROQ_API_KEY",
  "HF_TOKEN",
  "KIMI_API_KEY",
  "META_API_KEY",
  "MINIMAX_API_KEY",
  "MINIMAX_CN_API_KEY",
  "MISTRAL_API_KEY",
  "MOONSHOT_API_KEY",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENROUTER_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
  "RADIUS_API_KEY",
  "TOGETHER_API_KEY",
  "TYPESAFE_API_KEY",
  "XAI_API_KEY",
  "XIAOMI_API_KEY",
  "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
  "XIAOMI_TOKEN_PLAN_CN_API_KEY",
  "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
  "ZAI_API_KEY",
  "ZAI_CODING_CN_API_KEY",
];

/** A program's state as a directory on another machine holds it: see
 * `HarnessImplementation.stateAway`. */
export type AwayState = {
  /** What of this machine's state goes with the program: its login and its settings, never every
   * session it ever had. One that is not there is left out. */
  readonly carried: readonly AwayEntry[];
  /** Directories made there, empty, for what the program fills itself (packages it installs). */
  readonly made?: readonly string[];
  /** The variables that make the program keep its state in `dir`. */
  readonly variables: (dir: string) => Readonly<Record<string, string>>;
  /** Variables of that machine's own environment that would lead the program out of `dir`. */
  readonly unset?: readonly string[];
  /** For a program no variable points anywhere: scripts by the program's name, first on the
   * pane's `PATH`, each of which starts the real one on `dir`. */
  readonly programs?: (dir: string) => Readonly<Record<string, string>>;
  /** Corvi's own extension, for a program that finds it in its state: a link at `as` to `source`
   * of the checkout that machine runs Corvi from, never a copy of this one's. */
  readonly extension?: { readonly as: string; readonly source: string };
  /** For a generated environment: make the copy of it that a pane there gets. */
  readonly generatedEnvironment?: (input: GeneratedAway) => Effect.Effect<readonly string[], TranscriptError>;
  /** The variables the program takes a login from, or where to use one. The worker machine's own
   * are never seen by it: it gets this machine's value, or none. */
  readonly credentials: readonly string[];
  /** Its sessions, which go with a change and come back with it: files to copy, or, for a program
   * that keeps them and its login where no copy of a file would do, what it is asked for. */
  readonly sessions: AwaySessions | AskedState;
  /** What of the user's own setup does not go, each as a person reads it ("the plugin x"). */
  readonly notCarried: readonly string[];
};

/** A file or a directory of the program's state on this machine, and its place in the directory
 * that holds its state on another. */
export type AwayEntry = {
  readonly from: string;
  /** Relative to the directory, `/`-separated. */
  readonly as: string;
  /** What of a directory stays, relative to it. */
  readonly except?: readonly string[];
  /** A file the program rewrites as it runs (a login it renews): whichever machine wrote it last
   * is copied to the other, so neither is left with a login the other has used up. */
  readonly follows?: boolean;
  /** For a login the program keeps in this machine's keyring rather than at `from`: one that is
   * made on another machine is kept by Corvi, and goes there the next time, while `from` is not
   * there. `from` is never made: the program here would take it for its own. */
  readonly keptApart?: boolean;
  /** For a file about this machine's directories: its text for the other machine, with only what
   * is about the change, whose directories (however spelled) are `from` here and `to` there. */
  readonly rewrite?: (
    text: string,
    change: { readonly from: readonly string[]; readonly to: string },
  ) => string;
};

/** A generated environment's directory, and where the copy for another machine is made. */
export type GeneratedAway = {
  /** The directory as it was generated here, and the empty one to make the copy in. */
  readonly from: string;
  readonly to: string;
  /** Where the program's carried state is on that machine. */
  readonly state: string;
  /** A path of this machine that Corvi puts there itself (its checkout, the change, the pane's
   * skills) as it is there; undefined for any other. */
  readonly delivered: (path: string) => string | undefined;
};

/** Copy the sessions under `from.root` that ran in one of `from.directories`, or below, to
 * `to.root` as sessions that ran in `to.directory`: every place a session is filed under and every
 * path it records says the new directory. Answers how many were copied. */
export type CopySessions = (input: {
  readonly from: { readonly root: string; readonly directories: readonly string[] };
  readonly to: { readonly root: string; readonly directory: string };
}) => Effect.Effect<number, TranscriptError>;

export type AwaySessions = {
  readonly kind: "files";
  /** Where this machine keeps them. */
  readonly root: string;
  /** Where the directory keeps them, relative to it. */
  readonly as: string;
  /** Take the change's sessions there; left out for a program that cannot go on with one in
   * another directory. */
  readonly go?: CopySessions;
  /** Bring back what the directory has. */
  readonly back: CopySessions;
};

/** The program on one of the two machines, with its state where it is there. */
export type AskedProgram = {
  /** Run it and answer what it printed; fails when it does. What is secret goes over `stdin`. */
  readonly run: (
    args: readonly string[],
    options?: { readonly stdin?: string },
  ) => Effect.Effect<string, TranscriptError>;
  readonly makeDirectory: (path: string) => Effect.Effect<void, TranscriptError>;
  /** Give it `content` as a file only this user reads, gone again once `use` ends. */
  readonly withFile: <A>(
    content: string,
    use: (path: string) => Effect.Effect<A, TranscriptError>,
  ) => Effect.Effect<A, TranscriptError>;
};

export type AskedState = {
  readonly kind: "asked";
  /** The login as text that is the same while the login is; undefined when there is none. */
  readonly readLogin: (program: AskedProgram) => Effect.Effect<string | undefined, TranscriptError>;
  /** Make it the program's login, in place of what it has. */
  readonly writeLogin: (program: AskedProgram, login: string) => Effect.Effect<void, TranscriptError>;
  /** Whether the program renews this login by itself, so that it has to be followed. */
  readonly renews: (login: string) => boolean;
  /** As `CopySessions`, between two programs. A session the other has and that differs is
   * replaced, and left as it was when that fails. */
  readonly copySessions: (input: {
    readonly from: { readonly program: AskedProgram; readonly directories: readonly string[] };
    readonly to: { readonly program: AskedProgram; readonly directory: string };
  }) => Effect.Effect<number, TranscriptError>;
};

/** Trust for a directory, given before the program opens on it so it does not stop on its own
 * trust question. Never fails: a failure is logged, and the program then asks as it would. */
export type TrustInput = {
  /** The root everything trusted lies under: the changes root, or the orchestrator's directory. */
  readonly root: string;
  readonly directory: string;
  /** The environment the pane's program gets. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  /** For a directory on another machine, which cannot be looked at here: the repositories in it,
   * each trusted beside `root`. */
  readonly repositoriesThere?: readonly string[];
};

export type HarnessImplementation = {
  /** The id profiles and records name it by (`harness: pi`). */
  readonly id: string;
  /** How a person calls it ("Claude Code"). */
  readonly label: string;
  /** The program its launches run, which must be on the pane's PATH. */
  readonly program: string;

  // Start and resume.
  readonly subagent: {
    /** The id a subagent's session is pinned to, the same at every start of that subagent. */
    readonly sessionId: (changeId: string, subagentId: string) => string;
    /** The command that starts, or resumes, a subagent's session. */
    readonly launch: (input: SubagentLaunchInput) => HarnessLaunch;
    /** Whether the harness profile's effort is pinned on the subagent's record: a program that
     * takes its effort only from the command line. */
    readonly pinsEffort: boolean;
  };
  /** The shell command a harness window runs, after `exec`'s warnings line. */
  readonly windowCommand: (input: WindowCommandInput) => string;
  /** Whether a session can be resumed by its id. */
  readonly resume: "by-id" | "none";
  /** A new session id, for a harness whose prompted window opens a session made first. */
  readonly newSessionId?: () => string;

  // Pane environment.
  /** The variables every pane gets for this program, given the pane's environment so far: a value
   * of `undefined` removes the variable. */
  readonly paneEnvironment: (
    env: Readonly<Record<string, string | undefined>>,
    pane: PaneContext,
  ) => Readonly<Record<string, string | undefined>>;
  /** The variables a profile adds to its pane, for a harness without a generated environment
   * (opencode's model). `serverEnv` is the server's own environment. */
  readonly profileVariables: (
    fields: HarnessProfileFields,
    serverEnv: Readonly<Record<string, string | undefined>>,
    input: ProfileVariablesInput,
  ) => Readonly<Record<string, string>>;
  /** For a harness whose environment is generated from the profile. */
  readonly generatedEnvironment?: GeneratedEnvironmentSupport;

  // Sending a turn.
  /** How a subagent's next message reaches it: its relay inside the program asks for it, or the
   * server types it into the pane (a program with hooks only). */
  readonly turns: "relay" | "typed-into-pane";

  // Transcripts.
  /** Its sessions: how its copies read, and its store, asked with the environment a pane's program
   * gets (undefined when there is nothing to ask, the harness not used here). */
  readonly transcripts:
    | {
        readonly copies: TranscriptCopies;
        readonly store: (
          env: Readonly<Record<string, string | undefined>>,
          home: string,
        ) => Effect.Effect<TranscriptStore | undefined>;
      }
    | "none";

  // State on a machine.
  /** Where the program keeps its own state on a machine (its login, its settings, its sessions),
   * given the machine's own environment, before Corvi changes anything for a pane, and the home
   * directory. `paths` are the files and directories; `variables` are the ones of that
   * environment that told the program where they are. A pane that does not run on this machine's
   * host (a container) is given exactly these paths of the home, at their own places, and those
   * variables under whatever Corvi sets: the program there is the user's own, and a session it
   * writes is resumed anywhere. */
  readonly stateOnMachine: (env: Readonly<Record<string, string | undefined>>, home: string) => MachineState;

  // State on another machine.
  /** How the program's state is laid out in a directory of its own, for a pane on a worker of
   * another machine: there the program runs with this machine's login and settings, never with
   * that machine's own (`docs/principles/decisions/agent-state-from-the-server.decision.md`).
   * Given what `stateOnMachine` is. `"none"` for a program that cannot be pointed at a directory:
   * it is refused there. */
  readonly stateAway: (
    env: Readonly<Record<string, string | undefined>>,
    home: string,
  ) => Effect.Effect<AwayState | "none">;

  // Install health.
  /** Corvi's extension for this program, when it is linked into the program's own plugin
   * directory rather than loaded from the running checkout in every pane. */
  readonly globalExtension?: GlobalExtension;

  // Models and efforts.
  readonly profile: HarnessProfileSupport;
  /** The directory its built-in harness profiles ship in, read flat as the built-in source: one
   * named after its id (`<id>.harness.md`, the chain end a file without a base can reach), and any
   * others it offers. */
  readonly builtinProfiles: string;
  /** Whether a profile's `model` reaches the program. */
  readonly takesModel: boolean;

  // Optional.
  readonly trust?: (input: TrustInput) => Effect.Effect<void>;
  readonly skills?: SkillsSupport;
};

/** A program's own skill folders, each holding one folder per skill: on the machine, and in a
 * checkout (relative to it). */
export type OwnSkillFolders = {
  /** On the machine, given the server's environment and home directory. */
  readonly machine: (env: Readonly<Record<string, string | undefined>>, home: string) => readonly string[];
  /** In a checkout, relative to its root (`/`-separated). */
  readonly checkout: readonly string[];
};

/** The registry's view of the implementations. */
export type HarnessRegistry = {
  readonly all: readonly HarnessImplementation[];
  /** The harness a change runs when nothing names one. */
  readonly default: HarnessImplementation;
  readonly get: (id: string) => HarnessImplementation | undefined;
  /** What discovery resolves profiles against: what each harness acts on, and the default
   * harness's built-in profile (its own id), which a user file without a base is based on. */
  readonly catalog: HarnessCatalog;
  /** Corvi's global extensions, in registry order. */
  readonly globalExtensions: readonly GlobalExtension[];
};

/** A registry over `implementations`, the first being the default. Ids must be unique. */
export const harnessRegistry = (implementations: readonly HarnessImplementation[]): HarnessRegistry => {
  const [first] = implementations;
  if (first === undefined) throw new Error("a harness registry needs at least one harness");
  const byId = new Map<string, HarnessImplementation>();
  for (const implementation of implementations) {
    if (byId.has(implementation.id)) throw new Error(`harness "${implementation.id}" is registered twice`);
    byId.set(implementation.id, implementation);
  }
  return {
    all: implementations,
    default: first,
    get: (id) => byId.get(id),
    catalog: {
      support: new Map(
        implementations.map((one) => [
          one.id,
          one.skills === undefined ? one.profile : { ...one.profile, skills: one.skills },
        ]),
      ),
      defaultBase: first.id,
    },
    globalExtensions: implementations.flatMap((one) =>
      one.globalExtension === undefined ? [] : [one.globalExtension],
    ),
  };
};

export type { ResolvedHarnessProfile };
