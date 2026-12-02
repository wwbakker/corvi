/**
 * argv → the operation it names and that operation's raw parameters.
 *
 * Pure apart from reading a profile file's text (`--from <path>`, or stdin), and run before
 * discovery: every mistake here is usage (exit 2) whether or not a server is up. The operation's
 * own schema and rules are applied next, by `prepare`, with the CLI's spelling of parameter names.
 */
import { readFile } from "node:fs/promises";

import { boolFlag, stringFlag, type ParsedArgs } from "./args.ts";
import { CliFailure, EXIT } from "./errors.ts";
import { MANUAL_PHASES } from "./operations/change.ts";
import { operationNamed, type AnyOperation, type ParameterName } from "./operations/index.ts";

/** A parsed command: the operation, and parameters still to be decoded by its schema. */
export type Command = {
  readonly operation: AnyOperation;
  readonly raw: Readonly<Record<string, unknown>>;
};

/** How the CLI spells a parameter: its flag, `--branch-name` for `branchName`. */
export const cliName: ParameterName = (key) =>
  `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

/** Only the keys whose value was given, so an absent flag stays absent. */
const given = (entries: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));

const command = (name: string, raw: Readonly<Record<string, unknown>> = {}): Command => ({
  operation: operationNamed(name),
  raw: given(raw),
});

export const messageNumberFlag = (args: ParsedArgs, name: string): number | undefined => {
  if (!args.flags.has(name)) return undefined;
  const raw = stringFlag(args, name);
  if (raw === undefined || !/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new CliFailure(`--${name} needs a positive message number`, EXIT.usage);
  }
  return Number(raw);
};

const flagIfTrue = (args: ParsedArgs, name: string): true | undefined =>
  boolFlag(args, name) ? true : undefined;

// --- change ---------------------------------------------------------------------------------

const changeCommand = (args: ParsedArgs): Command => {
  const [, sub, ...rest] = args.positionals;
  switch (sub) {
    case "list":
    case "show":
      return command(`change.${sub}`);
    case "create": {
      const id = rest[0];
      if (id === undefined || id === "") throw new CliFailure("change create needs an id", EXIT.usage);
      const title = stringFlag(args, "title");
      if (title === undefined || title === "") {
        throw new CliFailure("change create needs --title <title>", EXIT.usage);
      }
      return command("change.create", {
        id,
        title,
        branch: stringFlag(args, "branch"),
        workspace: stringFlag(args, "workspace"),
      });
    }
    case "complete":
    case "cancel":
      return command(`change.${sub}`, { force: flagIfTrue(args, "force") });
    case "phase": {
      const phase = rest[0];
      if (phase === undefined || !(MANUAL_PHASES as readonly string[]).includes(phase)) {
        throw new CliFailure(`change phase needs one of: ${MANUAL_PHASES.join(", ")}`, EXIT.usage);
      }
      return command("change.phase", { phase });
    }
    case "repository":
      return repositoryCommand(args);
    default:
      throw new CliFailure(
        sub === undefined
          ? "change needs a command: list, create, show, complete, cancel, phase, repository"
          : `unknown change command: ${sub}`,
        EXIT.usage,
      );
  }
};

const repositoryCommand = (args: ParsedArgs): Command => {
  const [, , sub, target] = args.positionals;
  if (sub === "list") return command("change.repository.list");
  if (sub === "remove") {
    if (target === undefined || target === "") {
      throw new CliFailure("change repository remove needs a name (repository list shows them)", EXIT.usage);
    }
    return command("change.repository.remove", { name: target, force: flagIfTrue(args, "force") });
  }
  if (sub !== "add") {
    throw new CliFailure(
      sub === undefined
        ? "change repository needs a command: list, add, remove"
        : `unknown repository command: ${sub}`,
      EXIT.usage,
    );
  }
  if (target === undefined || target === "") {
    throw new CliFailure("change repository add needs a path", EXIT.usage);
  }
  const location = stringFlag(args, "location");
  if (location !== undefined && location !== "new" && location !== "original") {
    throw new CliFailure(`--location takes new or original, not ${location}`, EXIT.usage);
  }
  const branch = stringFlag(args, "branch");
  if (branch !== undefined && branch !== "change" && branch !== "current" && branch !== "existing") {
    throw new CliFailure(`--branch takes change, current or existing, not ${branch}`, EXIT.usage);
  }
  const base = stringFlag(args, "base");
  const targetRef = stringFlag(args, "target");
  return command("change.repository.add", {
    path: target,
    location,
    branch,
    branchName: stringFlag(args, "branch-name"),
    base: base === "" ? undefined : base,
    target: targetRef === "" ? undefined : targetRef,
    force: flagIfTrue(args, "force"),
  });
};

// --- action -----------------------------------------------------------------------------------

const actionCommand = (args: ParsedArgs): Command => {
  const [, sub, key] = args.positionals;
  if (sub === "list") return command("action.list");
  if (sub === "run") {
    if (key === undefined) throw new CliFailure("action run needs a key", EXIT.usage);
    return command("action.run", { key, window: stringFlag(args, "window") });
  }
  throw new CliFailure(
    sub === undefined ? "action needs a command: list, run" : `unknown action command: ${sub}`,
    EXIT.usage,
  );
};

// --- subagent ---------------------------------------------------------------------------------

const subagentCommand = (args: ParsedArgs): Command => {
  const [, sub, ...rest] = args.positionals;
  const named = stringFlag(args, "subagent");
  const subId = (): string => {
    const id = named ?? rest[0];
    if (id === undefined || id === "") {
      throw new CliFailure(
        `${sub ?? "this"} needs a subagent id (--subagent <id>, or a positional)`,
        EXIT.usage,
      );
    }
    return id;
  };
  /** The text after the id: the first positional when the id came as a flag. */
  const text = (): string | undefined => (named === undefined ? rest[1] : rest[0]);
  const idempotencyKey = stringFlag(args, "idempotency-key");
  switch (sub) {
    case "list":
      return command("subagent.list");
    case "show":
    case "open":
    case "close":
      return command(`subagent.${sub}`, { id: subId() });
    case "create": {
      const profile = rest[0];
      if (profile === undefined) throw new CliFailure("subagent create needs a profile key", EXIT.usage);
      return command("subagent.create", { profile, prompt: stringFlag(args, "prompt"), idempotencyKey });
    }
    case "send": {
      const id = subId();
      const body = text();
      if (body === undefined || body === "") throw new CliFailure("subagent send needs text", EXIT.usage);
      return command("subagent.send", { id, text: body, idempotencyKey });
    }
    case "await": {
      const positional = rest.filter((one) => one !== "");
      const ids = positional.length > 0 ? positional : named === undefined ? [] : [named];
      return command("subagent.await", {
        ids,
        all: flagIfTrue(args, "all"),
        turn: messageNumberFlag(args, "turn"),
      });
    }
    case "result":
      return command("subagent.result", { id: subId(), turn: messageNumberFlag(args, "turn") });
    case "next": {
      const after = stringFlag(args, "after");
      const parsed = after === undefined ? undefined : Number(after);
      return command("subagent.next", {
        id: subId(),
        after: parsed !== undefined && Number.isFinite(parsed) ? parsed : undefined,
      });
    }
    case "turn": {
      const id = named ?? rest[0];
      const body = text();
      if (id === undefined || body === undefined) {
        throw new CliFailure("subagent turn needs --subagent <id> and the reply text", EXIT.usage);
      }
      return command("subagent.turn", {
        id,
        text: body,
        inReplyTo: messageNumberFlag(args, "in-reply-to"),
        idempotencyKey,
      });
    }
    case "profile":
      return profileCommand(args, "subagent");
    default:
      throw new CliFailure(
        sub === undefined
          ? "subagent needs a command: list, show, create, open, close, send, await, result, next, turn"
          : `unknown subagent command: ${sub}`,
        EXIT.usage,
      );
  }
};

// --- profile files: action, subagent, harness ------------------------------------------------

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
};

/** `profile list|write|delete` (and `harness profile show`), `start` words into argv. */
const profileCommand = (args: ParsedArgs, family: "action" | "subagent" | "harness"): Command => {
  const noun = family === "harness" ? "harness profile" : "profile";
  const [sub, id] = args.positionals.slice(2);
  if (sub === "list") return command(`${family}.profile.list`);
  if (family === "harness" && sub === "show") {
    if (id === undefined || id === "") throw new CliFailure("harness profile show needs a key", EXIT.usage);
    return command("harness.profile.show", { key: id });
  }
  if (sub !== "write" && sub !== "delete") {
    throw new CliFailure(
      sub === undefined ? `${noun} needs a command: list, write, delete` : `unknown ${noun} command: ${sub}`,
      EXIT.usage,
    );
  }
  if (id === undefined || id === "") throw new CliFailure(`${noun} ${sub} needs an id`, EXIT.usage);
  if (sub === "write" && stringFlag(args, "from") === undefined && process.stdin.isTTY === true) {
    throw new CliFailure(
      `${noun} write needs the file's text: --from <path>, or pipe it to stdin`,
      EXIT.usage,
    );
  }
  const scope = stringFlag(args, "scope");
  if (scope === undefined)
    throw new CliFailure(`${noun} needs --scope global|workspace|repository`, EXIT.usage);
  if (scope !== "global" && scope !== "workspace" && scope !== "repository") {
    throw new CliFailure(`--scope takes global, workspace or repository, not ${scope}`, EXIT.usage);
  }
  return command(`${family}.profile.${sub}`, {
    id,
    scope,
    workspace: stringFlag(args, "workspace"),
    repository: stringFlag(args, "repository"),
  });
};

/** A profile write's text: `--from <path>`, or stdin. Read once the command is known to be valid,
 * so a bad flag never waits on stdin. */
export const withProfileText = async (args: ParsedArgs, parsed: Command): Promise<Command> => {
  if (!parsed.operation.name.endsWith(".profile.write")) return parsed;
  const noun = parsed.operation.name.startsWith("harness.") ? "harness profile" : "profile";
  const from = stringFlag(args, "from");
  const text = from === undefined ? await readStdin() : await readFile(from, "utf8").catch(() => undefined);
  if (text === undefined) throw new CliFailure(`cannot read ${from ?? "stdin"}`, EXIT.usage);
  if (text.trim() === "") {
    throw new CliFailure(
      `${noun} write needs the file's text: --from <path>, or pipe it to stdin`,
      EXIT.usage,
    );
  }
  return { ...parsed, raw: { ...parsed.raw, content: text } };
};

// --- harness, status, workspace -----------------------------------------------------------------

const harnessCommand = (args: ParsedArgs): Command => {
  const sub = args.positionals[1];
  if (sub === "list") return command("harness.list");
  if (sub === "profile") return profileCommand(args, "harness");
  throw new CliFailure(`unknown harness command: ${sub ?? ""}`.trim(), EXIT.usage);
};

const statusCommand = (args: ParsedArgs): Command => {
  const status = args.positionals[1];
  if (status !== "working" && status !== "waiting" && status !== "clear") {
    throw new CliFailure("status needs working, waiting or clear", EXIT.usage);
  }
  return command("status", {
    status,
    name: stringFlag(args, "name"),
    sessionName: stringFlag(args, "session-name"),
    message: stringFlag(args, "message"),
  });
};

const workspaceCommand = (args: ParsedArgs): Command => {
  const sub = args.positionals[1];
  if (sub === "list") return command("workspace.list");
  throw new CliFailure(
    sub === undefined ? "workspace needs a command: list" : `unknown workspace command: ${sub}`,
    EXIT.usage,
  );
};

/** The command argv names. Group help (a bare group) is the caller's, before this. */
export const commandFor = (args: ParsedArgs): Command => {
  const [group] = args.positionals;
  switch (group) {
    case "change":
      return changeCommand(args);
    case "action":
      return args.positionals[1] === "profile" ? profileCommand(args, "action") : actionCommand(args);
    case "subagent":
      return subagentCommand(args);
    case "harness":
      return harnessCommand(args);
    case "status":
      return statusCommand(args);
    case "workspace":
      return workspaceCommand(args);
    default:
      throw new CliFailure(`unknown command: ${group ?? ""}`.trim(), EXIT.usage);
  }
};
