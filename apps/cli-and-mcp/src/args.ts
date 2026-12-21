/**
 * The smallest argv parser the CLI needs: long flags with an optional `--flag=value` or
 * `--flag value` form, everything else a positional. No short flags and no sub-parser library —
 * the surface is small enough that a dependency would be larger than the thing it replaces.
 */
import { flagNames } from "./command.ts";

export type ParsedArgs = {
  readonly positionals: readonly string[];
  /** Flags in the order they were seen, so a repeated flag keeps its last value. */
  readonly flags: ReadonlyMap<string, string | boolean>;
};

const FLAGS = flagNames();

/** The flags that take a value, over every operation and the global ones: everything else is a
 * switch, so `--json change list` cannot read "change" as the value of "json". Generated from the
 * operation table, so a new parameter is a known flag without a second list to keep. */
export const VALUE_FLAGS: ReadonlySet<string> = FLAGS.values;

/** The switches. Kept beside the value flags so an unknown flag can be refused rather than
 * silently accepted, and so a typo never becomes a switch. */
export const BOOLEAN_FLAGS: ReadonlySet<string> = FLAGS.switches;

export const isKnownFlag = (name: string): boolean => VALUE_FLAGS.has(name) || BOOLEAN_FLAGS.has(name);

export const parseArgs = (
  argv: readonly string[],
  valueFlags: ReadonlySet<string> = VALUE_FLAGS,
): ParsedArgs => {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";
    if (arg === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      if (equals !== -1) {
        flags.set(arg.slice(2, equals), arg.slice(equals + 1));
        continue;
      }
      const name = arg.slice(2);
      const next = argv[index + 1];
      if (valueFlags.has(name) && next !== undefined && !next.startsWith("-")) {
        flags.set(name, next);
        index++;
      } else {
        flags.set(name, true);
      }
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, flags };
};

export const stringFlag = (args: ParsedArgs, name: string): string | undefined => {
  const value = args.flags.get(name);
  return typeof value === "string" ? value : undefined;
};

export const boolFlag = (args: ParsedArgs, name: string): boolean =>
  args.flags.get(name) === true || args.flags.get(name) === "true";
