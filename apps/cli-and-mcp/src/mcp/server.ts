/**
 * `corvi mcp`: the agent-facing operations as an MCP server over stdio.
 *
 * A harness inside a Corvi pane starts it as a child process with the pane's environment
 * (its role, `@corvi/contracts/pane-role`, and the session identity) and talks JSON-RPC over stdin/stdout; it exits when
 * stdin closes. `initialize` and `tools/list` are answered from the operation table without a
 * server, so a harness starts even while Corvi is restarting; each call then finds the server the
 * way the CLI does (`./tools.ts`), so a server restarted on another port is found again.
 */
import { Cause, Context, Effect, Exit, Layer, PlatformError, Schedule, Sink, Stdio, Stream } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";

import { subagentsOfPane } from "@corvi/contracts/change-workflow";
import { CHANGE_PROJECT_ENV } from "@corvi/contracts/projects";
import { questionsThroughCorvi } from "@corvi/contracts/questions";

import { resolveRole } from "../change-context.ts";
import { EXIT } from "../errors.ts";
import {
  callTool,
  serverInstructions,
  toolDefinitions,
  type CallContext,
  type ToolDefinition,
} from "./tools.ts";

/** How often a call still running tells the client it is alive: below pi's default request
 * timeout (60 s), which a progress notification resets, so `subagent await` can wait its 30
 * minutes. `CORVI_MCP_PROGRESS_MS` overrides it, as `CORVI_SUBAGENT_POLL_MS` does one request's
 * park. */
const progressEveryMs = (env: CallContext["env"]): number => {
  const configured = Number(env.CORVI_MCP_PROGRESS_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 20_000;
};

/** The MCP protocol versions served: every one the harnesses may negotiate. */
const PROTOCOLS = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05,
] as const;

/** Node's stdin and stdout as Effect's `Stdio`, without a platform package. */
const nodeStdio = (): Layer.Layer<Stdio.Stdio> =>
  Layer.succeed(
    Stdio.Stdio,
    Stdio.make({
      args: Effect.succeed(process.argv.slice(2)),
      stdin: Stream.fromAsyncIterable(process.stdin as AsyncIterable<Uint8Array>, (cause) =>
        PlatformError.systemError({ _tag: "Unknown", module: "Stdio", method: "stdin", cause }),
      ),
      stdout: () =>
        Sink.forEach((chunk: string | Uint8Array) => Effect.sync(() => void process.stdout.write(chunk))),
      stderr: () =>
        Sink.forEach((chunk: string | Uint8Array) => Effect.sync(() => void process.stderr.write(chunk))),
    }),
  );

const toCallToolResult = (result: Awaited<ReturnType<typeof callTool>>): McpSchema.CallToolResult =>
  new McpSchema.CallToolResult({
    isError: result.isError,
    content: [{ type: "text", text: result.text }],
  });

/** Register one tool: its handler runs the call, aborting it when the client cancels, and sends
 * progress while it runs when the client asked for progress. */
const registerTool = (
  definition: ToolDefinition,
  context: Omit<CallContext, "signal">,
): Effect.Effect<void, never, McpServer.McpServer> =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    yield* server.addTool({
      tool: new McpSchema.Tool({
        name: definition.name,
        description: definition.description,
        inputSchema: definition.inputSchema as McpSchema.Tool["inputSchema"],
      }),
      annotations: Context.empty(),
      handle: (payload) =>
        Effect.gen(function* () {
          const request = yield* McpSchema.McpRequestContext;
          const token = (request.requestMetadata as { progressToken?: string | number } | undefined)
            ?.progressToken;
          const call = Effect.tryPromise({
            try: (signal) => callTool(definition, payload, { ...context, signal }),
            catch: (error) => error,
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed({
                isError: true,
                text: `${definition.name} failed: ${error instanceof Error ? error.message : String(error)}`,
              }),
            ),
          );
          let progress = 0;
          const heartbeat =
            token === undefined
              ? Effect.never
              : Effect.sleep(progressEveryMs(context.env)).pipe(
                  Effect.andThen(
                    Effect.suspend(() =>
                      server.notifications["notifications/progress"]({
                        progressToken: token,
                        progress: ++progress,
                        message: "still running",
                      }),
                    ),
                  ),
                  Effect.ignore,
                  Effect.repeat(Schedule.forever),
                  Effect.andThen(Effect.never),
                );
          const result = yield* Effect.raceFirst(call, heartbeat);
          return toCallToolResult(result);
        }),
    });
  });

/** Serve until stdin closes: exit 0 then. A server that fails to start or stops on an error
 * says why on stderr, which the harness logs, and exits 1. */
export const runMcpServer = async (options: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
}): Promise<number> => {
  // The pane's own role: a tool call that names a change acts on that change, but which tools
  // are offered is decided by whose pane this is.
  const role = await resolveRole({ env: options.env, cwd: options.cwd });
  const context = { env: options.env, cwd: options.cwd };
  const subagents = subagentsOfPane(options.env);
  const projectDirectory = options.env[CHANGE_PROJECT_ENV];
  const setup = {
    questionsThroughCorvi: questionsThroughCorvi(options.env),
    ...(subagents === undefined ? {} : { subagents }),
    ...(projectDirectory ? { projectDirectory } : {}),
  };
  const registrations = Layer.effectDiscard(
    Effect.forEach(toolDefinitions(role, setup), (definition) => registerTool(definition, context), {
      discard: true,
    }),
  );
  // The tools are registered before the server reads its first request (`registrations`), so a
  // harness that sends `tools/list` at once sees all four.
  const serverLayer = McpServer.layerStdio({
    name: "corvi",
    version: "1.0.0",
    instructions: serverInstructions(role, setup),
    protocols: PROTOCOLS,
    registrations,
  }).pipe(Layer.provide(nodeStdio()));
  const exit = await Effect.runPromiseExit(Layer.launch(serverLayer) as Effect.Effect<never, unknown, never>);
  // stdin closing ends the server by interrupting it: the normal way out.
  if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return EXIT.ok;
  process.stderr.write(`corvi mcp stopped: ${Cause.pretty(exit.cause)}\n`);
  return EXIT.failure;
};
