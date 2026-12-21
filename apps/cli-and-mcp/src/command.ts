/**
 * argv → the operation it names and that operation's raw parameters, generated from the table.
 *
 * The command words are each operation's `cliPath`; every parameter is a `--flag` spelled from
 * its key (`branchName` → `--branch-name`), except one its `cli` shape takes as a file's text
 * (`--from <path>`, or stdin). Its `cli` shape may also take some positionally (and still by their
 * flag) or by another flag (`--subagent <id>`). Values are
 * coerced by the parameter's type and then decoded by the operation's schema in `prepare`, so a
 * mistake is a usage failure (exit 2) before any server is asked.
 */
import { readFile } from "node:fs/promises";
import { SUBAGENT_AWAIT_DEFAULT_WAIT_SECONDS } from "@corvi/contracts/subagents";

import type { ParsedArgs } from "./args.ts";
import { CliFailure, EXIT } from "./errors.ts";
import {
  OPERATIONS,
  parameterSpecs,
  type AnyOperation,
  type InvocationValue,
  type ParameterName,
  type ParameterSpec,
  type Surface,
} from "./operations/index.ts";

/** Flags every command takes, read by the entrypoint rather than by an operation. */
export const GLOBAL_VALUE_FLAGS: readonly string[] = ["change", "server"];
export const GLOBAL_SWITCHES: readonly string[] = ["json", "help"];
/** The flag a text parameter is read from, when it is not piped to stdin. */
export const TEXT_FLAG = "from";

/** A parsed command: the operation, and parameters still to be decoded by its schema. */
export type Command = {
  readonly operation: AnyOperation;
  readonly raw: Readonly<Record<string, unknown>>;
};

const kebab = (key: string): string => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** Whether an operation takes `key` positionally (as well as by its flag). */
const isPositional = (op: AnyOperation, key: string): boolean => op.cli?.positionals?.includes(key) === true;

/** How the CLI spells one operation's parameter in a message: `<id>` for a positional, the
 * flag (`--branch-name`) for the rest. */
export const cliNames =
  (op: AnyOperation): ParameterName =>
  (key) =>
    isPositional(op, key) ? `<${kebab(key)}>` : `--${kebab(key)}`;

/** The CLI as a surface: how its messages and next steps name operations and parameters. */
export const CLI_SURFACE: Surface = {
  command: (op) => op.cliPath.join(" "),
  names: cliNames,
  change: "--change <id>",
  enabled: (key) => `--${kebab(key)}`,
  invocation: (op, params) => {
    const words = (value: InvocationValue): readonly string[] =>
      typeof value === "object" ? value : [String(value)];
    const positionals = (op.cli?.positionals ?? [])
      .filter((key) => key in params)
      .flatMap((key) => words(params[key]!));
    const flags = Object.entries(params)
      .filter(([key]) => !isPositional(op, key))
      .flatMap(([key, value]) => {
        const flag = `--${kebab(key)}`;
        // A switch is there or not; a list repeats its flag, one value each.
        if (typeof value === "boolean") return value ? [flag] : [];
        return words(value).map((word) => `${flag} ${word}`);
      });
    return ["corvi", ...op.cliPath, ...positionals, ...flags].join(" ");
  },
  awaitWaitSeconds: SUBAGENT_AWAIT_DEFAULT_WAIT_SECONDS,
  longAwaitAdvice: "; run it in a background shell when that is longer than your shell allows",
};

// --- The command tree --------------------------------------------------------------------------

type Node = { readonly children: Map<string, Node>; operation?: AnyOperation };

const ROOT: Node = (() => {
  const root: Node = { children: new Map() };
  for (const op of OPERATIONS) {
    let node = root;
    for (const word of op.cliPath) {
      let child = node.children.get(word);
      if (child === undefined) {
        child = { children: new Map() };
        node.children.set(word, child);
      }
      node = child;
    }
    node.operation = op;
  }
  return root;
})();

/** The command words under a path, in table order: `["list", "show", …]` for `["subagent"]`. */
export const commandsUnder = (path: readonly string[]): readonly string[] => {
  let node: Node | undefined = ROOT;
  for (const word of path) node = node?.children.get(word);
  return node === undefined ? [] : [...node.children.keys()];
};

/** The operation the leading words name, and how many words that took; undefined when they name
 * none (a group, or a typo). Never throws: it is also asked before argv is known to be valid. */
export const operationAt = (
  positionals: readonly string[],
): { readonly operation: AnyOperation; readonly words: number } | undefined => {
  let node = ROOT;
  for (let index = 0; index < positionals.length; index++) {
    if (node.operation !== undefined) return { operation: node.operation, words: index };
    const child = node.children.get(positionals[index]!);
    if (child === undefined) return undefined;
    node = child;
  }
  return node.operation === undefined ? undefined : { operation: node.operation, words: positionals.length };
};

/** Every flag an operation takes, by name, with the parameter key it sets. A positional
 * parameter may be given as its flag too (`workflow done --outcome approved`): the MCP tools
 * name it so, and the positional is then skipped. */
const flagsOf = (op: AnyOperation): ReadonlyMap<string, string> => {
  const flags = new Map<string, string>();
  for (const spec of parameterSpecs(op)) {
    if (spec.key !== op.cli?.text) flags.set(kebab(spec.key), spec.key);
  }
  for (const [flag, key] of Object.entries(op.cli?.aliases ?? {})) flags.set(flag, key);
  return flags;
};

/** What a refused flag's message ends with: the flags the command does take, so the next call can
 * be right without reading the help. */
const acceptedFlags = (op: AnyOperation): string => {
  const list = (flags: readonly string[]): string => flags.map((flag) => `--${flag}`).join(", ");
  const own = [...flagsOf(op).keys(), ...(op.cli?.text === undefined ? [] : [TEXT_FLAG])];
  return `${op.cliPath.join(" ")} takes ${own.length === 0 ? "no flags of its own" : list(own)}; every command takes ${list([...GLOBAL_VALUE_FLAGS, ...GLOBAL_SWITCHES])}`;
};

/** The refusal of a flag no command takes. The words may name no command (a typo, a group): then
 * there are no flags to list. */
export const unknownFlag = (args: ParsedArgs, flag: string): CliFailure => {
  const found = operationAt(args.positionals);
  return new CliFailure(
    `unknown flag: --${flag}${found === undefined ? "" : ` — ${acceptedFlags(found.operation)}`}`,
    EXIT.usage,
  );
};

/** The flags that take a value and the switches, over every operation: what the tokenizer
 * needs to tell `--json change list` from `--change list`. */
export const flagNames = (): {
  readonly values: ReadonlySet<string>;
  readonly switches: ReadonlySet<string>;
} => {
  const values = new Set<string>([...GLOBAL_VALUE_FLAGS, TEXT_FLAG]);
  const switches = new Set<string>(GLOBAL_SWITCHES);
  for (const op of OPERATIONS) {
    const specs = new Map(parameterSpecs(op).map((spec) => [spec.key, spec]));
    for (const [flag, key] of flagsOf(op)) {
      (specs.get(key)?.type === "boolean" ? switches : values).add(flag);
    }
  }
  return { values, switches };
};

// --- argv → parameters --------------------------------------------------------------------------

/** One argv value as the parameter's type, so the schema sees a number or a boolean where it
 * expects one. A value that does not read as its type is passed on for the schema to refuse. */
const coerce = (spec: ParameterSpec, value: string | boolean): unknown => {
  switch (spec.type) {
    case "boolean":
      return value === true || value === "true" ? true : value === "false" ? false : value;
    case "integer":
    case "number":
      return typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
    case "array":
      return [value];
    default:
      return value;
  }
};

/** The command argv names. A bare group (its help) is the entrypoint's, before this. */
export const commandFor = (args: ParsedArgs): Command => {
  const found = operationAt(args.positionals);
  if (found === undefined) {
    // Walk as far as the words go, to say what the last good group takes.
    const path: string[] = [];
    for (const word of args.positionals) {
      if (!commandsUnder(path).includes(word)) {
        const takes = commandsUnder(path);
        throw new CliFailure(
          path.length === 0
            ? `unknown command: ${word}`
            : `unknown command: ${[...path, word].join(" ")} — ${path.join(" ")} takes ${takes.join(", ")}`,
          EXIT.usage,
        );
      }
      path.push(word);
    }
    throw new CliFailure(`${path.join(" ")} needs a command: ${commandsUnder(path).join(", ")}`, EXIT.usage);
  }
  const { operation: op, words } = found;
  const command = op.cliPath.join(" ");
  const specs = new Map(parameterSpecs(op).map((spec) => [spec.key, spec]));
  const flags = flagsOf(op);
  const raw: Record<string, unknown> = {};

  for (const [flag, value] of args.flags) {
    if (GLOBAL_VALUE_FLAGS.includes(flag) || GLOBAL_SWITCHES.includes(flag)) continue;
    if (flag === TEXT_FLAG && op.cli?.text !== undefined) continue;
    const key = flags.get(flag);
    if (key === undefined) {
      throw new CliFailure(`${command} does not take --${flag} — ${acceptedFlags(op)}`, EXIT.usage);
    }
    const spec = specs.get(key)!;
    // A value flag with no value (`--turn` last, or before `-3`): say what it needs now, before
    // a stray word reads as a positional.
    if (value === true && spec.type !== "boolean") {
      throw new CliFailure(`${command} needs --${flag}: ${spec.description}`, EXIT.usage);
    }
    raw[key] = coerce(spec, value);
  }

  const remaining = args.positionals.slice(words);
  for (const key of op.cli?.positionals ?? []) {
    if (key in raw) continue;
    const spec = specs.get(key)!;
    if (spec.type === "array") {
      // Every word, an empty one included: the schema refuses an empty id rather than an
      // `await ""` quietly becoming an await on every subagent.
      raw[key] = remaining.splice(0);
      break;
    }
    const word = remaining.shift();
    if (word !== undefined) raw[key] = coerce(spec, word);
  }
  if (remaining.length > 0) {
    throw new CliFailure(`${command} takes no more arguments: ${remaining.join(" ")}`, EXIT.usage);
  }
  return { operation: op, raw };
};

// --- A text parameter: --from <path>, or stdin ----------------------------------------------------

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
};

/** The command's text parameter is still to be read: say so before anything else, rather than
 * waiting on a terminal for text that is not coming. */
export const textCheck = (parsed: Command, from: string | undefined): void => {
  if (parsed.operation.cli?.text === undefined || from !== undefined || process.stdin.isTTY !== true) return;
  throw new CliFailure(
    `${parsed.operation.cliPath.join(" ")} needs the file's text: --${TEXT_FLAG} <path>, or pipe it to stdin`,
    EXIT.usage,
  );
};

/** The command with its text parameter read: `--from <path>`, or stdin. */
export const withText = async (parsed: Command, from: string | undefined): Promise<Command> => {
  const key = parsed.operation.cli?.text;
  if (key === undefined) return parsed;
  const text = from === undefined ? await readStdin() : await readFile(from, "utf8").catch(() => undefined);
  if (text === undefined) throw new CliFailure(`cannot read ${from ?? "stdin"}`, EXIT.usage);
  if (text.trim() === "") {
    throw new CliFailure(
      `${parsed.operation.cliPath.join(" ")} needs the file's text: --${TEXT_FLAG} <path>, or pipe it to stdin`,
      EXIT.usage,
    );
  }
  return { ...parsed, raw: { ...parsed.raw, [key]: text } };
};
