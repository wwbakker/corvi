/**
 * The Corvi CLI entrypoint: argv -> the operation it names (`./command.ts`) -> its parameters,
 * decoded and checked before discovery -> server resolution -> the operation (`./operations`)
 * -> stdout + exit code.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ClientError } from "@corvi/client";
import { boolFlag, isKnownFlag, parseArgs, stringFlag } from "./args.ts";
import { resolveRole } from "./change-context.ts";
import { CLI_SURFACE, commandFor, textCheck, TEXT_FLAG, unknownFlag, withText } from "./command.ts";
import { connect } from "./connection.ts";
import { CliFailure, EXIT } from "./errors.ts";
import { COMMANDS, GROUP_HELP, USAGE, needsChange } from "./help.ts";
import { runMcpServer } from "./mcp/server.ts";
import { inboxNoticeFor, perform, prepare } from "./operations/index.ts";
import { forceRefusal } from "./operations/shared.ts";

export type Io = {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
};

export { COMMANDS, GROUP_HELP, needsChange, forceRefusal };

const WORKER_PROGRAM = fileURLToPath(new URL("../../worker/bin/corvi-worker", import.meta.url));

const fail = (
  io: Io,
  json: boolean,
  message: string,
  exitCode: number,
  status?: number,
  body?: unknown,
): number => {
  io.err(
    json
      ? JSON.stringify({
          error: message,
          exitCode,
          ...(status === undefined ? {} : { status }),
          ...(body === undefined ? {} : { body }),
        })
      : message,
  );
  return exitCode;
};

const report = (error: unknown, io: Io, json: boolean): number => {
  if (error instanceof CliFailure) return fail(io, json, error.message, error.exitCode);
  if (error instanceof ClientError) {
    const refused = error.status === 400 || error.status === 404 || error.status === 409;
    // No status: the request never reached a server that answered.
    const code = error.status === undefined ? EXIT.noServer : refused ? EXIT.refused : EXIT.failure;
    return fail(io, json, error.message, code, error.status, error.body);
  }
  return fail(io, json, error instanceof Error ? error.message : String(error), EXIT.failure);
};

/** The value flags every command takes, with what each needs. */
const GLOBAL_FLAG_VALUES: ReadonlyMap<string, string> = new Map([
  ["change", "the change's id"],
  ["server", "the server's URL"],
  [TEXT_FLAG, "the path of the file to read"],
]);

export const run = async (
  argv: readonly string[],
  io: Io,
  options: { readonly cwd?: string; readonly env?: Record<string, string | undefined> } = {},
): Promise<number> => {
  let json = false;
  try {
    const env = options.env ?? process.env;
    // `corvi mcp` serves the same operations to a harness over stdio, until stdin closes.
    if (argv.length === 1 && argv[0] === "mcp") {
      return await runMcpServer({ env, cwd: options.cwd ?? process.cwd() });
    }
    // This machine for another Corvi: the program that runs its sessions does it, with or without a
    // server here.
    if (argv[0] === "machine" && (argv[1] === "join" || argv[1] === "leave"))
      return (
        spawnSync(WORKER_PROGRAM, argv.slice(1), { env: env as NodeJS.ProcessEnv, stdio: "inherit" })
          .status ?? EXIT.failure
      );
    const args = parseArgs(argv);
    json = boolFlag(args, "json");
    if (boolFlag(args, "help") || args.positionals.length === 0) {
      const [asked] = args.positionals;
      io.out(asked !== undefined && Object.hasOwn(GROUP_HELP, asked) ? GROUP_HELP[asked]! : USAGE);
      return EXIT.ok;
    }
    for (const name of args.flags.keys()) {
      if (!isKnownFlag(name)) throw unknownFlag(args, name);
    }
    // The flags every command reads before its operation: one given without its value would
    // otherwise fall back to the default (the pane's change, discovery, stdin) unseen.
    for (const [name, needs] of GLOBAL_FLAG_VALUES) {
      if (args.flags.get(name) === true) throw new CliFailure(`--${name} needs ${needs}`, EXIT.usage);
    }
    if (args.positionals[0] === "mcp") {
      throw new CliFailure("mcp takes no arguments or flags: a harness starts it as `corvi mcp`", EXIT.usage);
    }
    const [bare, bareCommand] = args.positionals;
    const bareFamily = bare === "subagent" || bare === "harness" ? bare : undefined;
    // A bare group prints its usage; with flags it is a command missing its words, which the
    // grammar below refuses (exit 2) rather than answering with help.
    const onlyOutputFlags = [...args.flags.keys()].every((name) => name === "json");
    if (
      bare !== undefined &&
      onlyOutputFlags &&
      ((args.positionals.length === 1 && Object.hasOwn(GROUP_HELP, bare)) ||
        (args.positionals.length === 2 && bareCommand === "profile" && bareFamily !== undefined))
    ) {
      io.out(GROUP_HELP[bare] ?? "");
      return EXIT.ok;
    }
    const parsed = commandFor(args);
    // A text parameter (a profile file) is read last: every other mistake is said first, and a
    // bare terminal is refused rather than waited on.
    const from = stringFlag(args, TEXT_FLAG);
    textCheck(parsed, from);
    const textKey = parsed.operation.cli?.text;
    // The operation's own rules wait for the text: they may be about it (`inbox ask` parses it).
    if (textKey !== undefined)
      prepare(parsed.operation, { ...parsed.raw, [textKey]: "(not read yet)" }, CLI_SURFACE, {
        rules: false,
      });
    const command = await withText(parsed, from);
    const params = prepare(command.operation, command.raw, CLI_SURFACE);
    const role = await resolveRole({
      flag: stringFlag(args, "change"),
      env,
      cwd: options.cwd ?? process.cwd(),
    });
    const { client, rediscover } = await connect({
      url: stringFlag(args, "server"),
      env,
      changeId: needsChange(args.positionals) && role.role === "change" ? role.changeId : undefined,
    });
    const outcome = await perform(
      command.operation,
      { client, rediscover, role, env, cwd: options.cwd ?? process.cwd(), surface: CLI_SURFACE },
      params,
    );
    // JSON output is one value for a program to parse: the notice is for a reader.
    const notice = json
      ? undefined
      : await inboxNoticeFor(command.operation, { client, role, env, surface: CLI_SURFACE });
    io.out(json ? JSON.stringify(outcome.value) : outcome.human);
    if (notice !== undefined) io.out(`\n${notice}`);
    return outcome.exitCode;
  } catch (error) {
    return report(error, io, json);
  }
};

const isEntry = (): boolean => {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href;
};

if (isEntry()) {
  process.exit(
    await run(process.argv.slice(2), {
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}
