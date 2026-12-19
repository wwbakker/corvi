# @corvi/cli-and-mcp

## Owns

The `corvi` command line and `corvi mcp`, the MCP server agents in Corvi's terminals get their
tools from. Both are faces of one table of operations, so neither states an operation the other
lacks:

- `src/operations/`: the operation table. Each operation is defined once — its name and CLI path,
  its audience (an agent tool group, or `integration` for the extensions' protocol: `status`,
  `inbox next`, `subagent next`, `subagent turn`; in a group the orchestrator's pane has, also whether that pane
  is offered it), its parameters as an Effect Schema with a `description` on
  every one, its `check` (the rules a schema cannot state, worded through a `ParameterName` so
  each surface names parameters its own way), its `run` against `@corvi/client` returning an
  `Outcome` (value, human text, exit code), and its CLI shape (positionals, aliases, a text
  parameter read from `--from` or stdin).
- `src/command.ts`, `src/args.ts`, `src/help.ts`: the CLI generated from the table — the command
  tree, flag parsing and coercion, the usage text. `src/main.ts` is the entrypoint: parse, decode
  and check (usage failures, exit 2, before any server is asked), discover the server, perform,
  print.
- `src/mcp/`: `tools.ts` turns the table into one tool per group (`ToolGroup`), those the pane's
  role and setup call for, each a flat object with an `operation` enum (Claude refuses a tool schema that is not a
  plain object, so no union) and runs a call; `server.ts` serves them over stdio with
  `effect/ai`'s `McpServer`, with progress while a call runs and abort on cancellation.
- `src/connection.ts`: the one client a call uses, and finding its server again (`rediscover`) when an
  await outlives an app restart, which changes the port. It moves only to a server that is certainly
  the one, and never away from a named address that answered.
- `src/discovery.ts`, `src/change-context.ts`, `src/errors.ts`: finding the server (`--server`,
  `CORVI_URL`, the instance records, the dev port; the one that owns the change), the change
  (`--change`, the pane's role from `@corvi/contracts/pane-role`, the nearest `change.json`), and
  the exit codes.

`bin/corvi` is the shim Corvi puts on every pane's `PATH`.

## Invariants

- An operation's parameters, rules and wording live in the table; the CLI and the tools only
  spell what a message refers to, each through its `Surface` (`CLI_SURFACE` in `command.ts`,
  `MCP_SURFACE` in `mcp/tools.ts`): an operation, a parameter (`--branch-name` / `branchName`),
  the change (`--change` / `change`), a switch turned on, a next step to take. Every parameter has
  a description: the tools' schemas and the usage are built from them, and `parameterSpecs`
  throws without one.
- Integration operations are never tools: the extensions call them through the CLI, whose argv
  and exit codes are pinned by `tests/integration/app/cliContract.test.ts`.
- `corvi mcp` answers `initialize` and `tools/list` without a server and discovers the server on
  every call, so a pane outlives a restarted app. A call never throws: a mistake, refusal or
  missing server is an error result.
- The exit codes are stated in docs/manual/install.md; renumbering one breaks every script.

## Does not own

The server's API (`@corvi/client`, `@corvi/contracts`), the registration of `corvi mcp` in each
harness (`integrations/claude/.mcp.json`, `integrations/antigravity/plugin/mcp_config.json`,
`integrations/pi/src/mcp.ts`, the pane's `OPENCODE_CONFIG_CONTENT` that the `opencode`
implementation's `paneEnvironment` makes in `@corvi/opencode-harness`'s `src/node/config.ts`), or the pane environment that
puts `bin/corvi` on `PATH` (apps/server).

## Public entrypoints

- `@corvi/cli-and-mcp`: `run(argv, io, options)`, the CLI as a function (`corvi mcp` included).
- `bin/corvi`: the shim; runs `src/main.ts` with Node (type stripping) or Bun.

## Dependencies

`@corvi/client`, `@corvi/configuration`, `@corvi/contracts` and `effect` (Schema for the table,
`effect/ai` for the MCP server). Node built-ins are allowed.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`
(`tests/integration/app/cli.test.ts`, `cliContract.test.ts`, `mcp.test.ts`, and `apps/cli-and-mcp/test/operations.test.ts`, which
drives the real `corvi mcp` process over stdio against an isolated server).
