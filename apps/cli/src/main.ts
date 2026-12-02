/**
 * The Corvi CLI entrypoint: argv -> pre-discovery validation -> server resolution -> typed
 * `@corvi/client` call -> stdout + exit code.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { ClientError, makeCorviClient, type CorviClient } from "@corvi/client";
import { boolFlag, isKnownFlag, parseArgs, stringFlag, type ParsedArgs } from "./args.ts";
import { resolveChangeId } from "./change-context.ts";
import { clientProbe, resolveServer, serverCandidates } from "./discovery.ts";
import { CliFailure, EXIT } from "./errors.ts";
import { COMMANDS, GROUP_HELP, USAGE, needsChange, validateCommand } from "./help.ts";
import { actionCommand } from "./commands/action.ts";
import { changeCommand, createTarget, repositoryTarget } from "./commands/change.ts";
import { harnessCommand } from "./commands/harness.ts";
import {
  forceRefusal,
  messageNumberFlag,
  profileCommand,
  profileTarget,
  type Io,
} from "./commands/shared.ts";
import { statusCommand } from "./commands/status.ts";
import { awaitTarget, subagentCommand, turnInReplyTo } from "./commands/subagent.ts";
import { workspaceCommand } from "./commands/workspace.ts";

export { COMMANDS, GROUP_HELP, needsChange, forceRefusal, type Io };

const dispatch = async (
  client: CorviClient,
  changeId: string | undefined,
  args: ParsedArgs,
  json: boolean,
  io: Io,
): Promise<number> => {
  const [group, command] = args.positionals;
  if ((group === "action" || group === "subagent") && command === "profile") {
    await profileCommand(client, group, changeId, args, json, io);
    return EXIT.ok;
  }
  if (group === "harness") {
    await harnessCommand(client, changeId, args, json, io);
    return EXIT.ok;
  }
  if (group === "change") return changeCommand(client, changeId, args, json, io).then(() => EXIT.ok);
  if (group === "action") return actionCommand(client, changeId, args, json, io).then(() => EXIT.ok);
  if (group === "subagent") return subagentCommand(client, changeId, args, json, io);
  if (group === "status") return statusCommand(client, args, json, io).then(() => EXIT.ok);
  if (group === "workspace") return workspaceCommand(client, args, json, io).then(() => EXIT.ok);
  throw new CliFailure(`unknown command: ${group}`, EXIT.usage);
};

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
    return fail(io, json, error.message, refused ? EXIT.refused : EXIT.failure, error.status, error.body);
  }
  return fail(io, json, error instanceof Error ? error.message : String(error), EXIT.failure);
};

export const run = async (
  argv: readonly string[],
  io: Io,
  options: { readonly cwd?: string; readonly env?: Record<string, string | undefined> } = {},
): Promise<number> => {
  let json = false;
  try {
    const env = options.env ?? process.env;
    const args = parseArgs(argv);
    json = boolFlag(args, "json");
    if (boolFlag(args, "help") || args.positionals.length === 0) {
      const [asked] = args.positionals;
      io.out(asked !== undefined && Object.hasOwn(GROUP_HELP, asked) ? GROUP_HELP[asked]! : USAGE);
      return EXIT.ok;
    }
    for (const name of args.flags.keys()) {
      if (!isKnownFlag(name)) throw new CliFailure(`unknown flag: --${name}`, EXIT.usage);
    }
    const [bare, bareCommand] = args.positionals;
    const bareFamily = bare === "action" || bare === "subagent" ? bare : undefined;
    if (
      bare !== undefined &&
      ((args.positionals.length === 1 && Object.hasOwn(GROUP_HELP, bare)) ||
        (args.positionals.length === 2 && bareCommand === "profile" && bareFamily !== undefined))
    ) {
      io.out(GROUP_HELP[bare] ?? "");
      return EXIT.ok;
    }
    validateCommand(args.positionals);
    const [checkedGroup, checkedCommand, checkedSub] = args.positionals;
    if (
      (checkedGroup === "action" || checkedGroup === "subagent") &&
      checkedCommand === "profile" &&
      (checkedSub === "write" || checkedSub === "delete")
    ) {
      profileTarget(args);
    }
    if (checkedGroup === "subagent" && checkedCommand === "turn") {
      turnInReplyTo(args);
    }
    if (checkedGroup === "subagent" && checkedCommand === "await") {
      awaitTarget(args);
    }
    if (checkedGroup === "subagent" && checkedCommand === "result") {
      messageNumberFlag(args, "turn");
    }
    if (checkedGroup === "change" && checkedCommand === "create") {
      createTarget(args);
    }
    if (checkedGroup === "change" && checkedCommand === "repository") {
      repositoryTarget(args);
    }
    const changeId = await resolveChangeId({
      flag: stringFlag(args, "change"),
      env: env.CORVI_CHANGE_ID,
      cwd: options.cwd ?? process.cwd(),
    });
    const candidates = await serverCandidates({
      url: stringFlag(args, "server"),
      envUrl: env.CORVI_URL,
      env,
    });
    const server = await resolveServer({
      candidates,
      changeId: needsChange(args.positionals) ? changeId : undefined,
      probe: clientProbe(),
    });
    const client = makeCorviClient({ baseUrl: server.url });
    return await dispatch(client, changeId, args, json, io);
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
