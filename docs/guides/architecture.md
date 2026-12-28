# Architecture

`bun run boundaries` enforces the dependency graph. The
[design principles and decisions](../principles/README.md) say why.

## Structure

Corvi is a modular application around a change, its repositories, terminals, and agents.
Capabilities own coherent domains. Workflows compose capabilities into application behavior.
Integrations implement external-system behavior. Applications assemble, expose, and present it.

The packages are in the ownership table below and in [the actual graph](#the-actual-graph). Each has
an `AGENTS.md` with what it owns, its entrypoints and its invariants.

Each harness integration has two halves. The program side (`integrations/<harness>/src`) runs
inside the program and depends on nothing. The Corvi side (`integrations/<harness>/harness`) runs
in the server and implements the harness contract from `@corvi/agents/harnesses`. The server's
registry (`apps/server/src/harnesses/registry.ts`) lists the implementations, the default first,
and everything else asks it.

Everything under `apps/*`, `packages/*`, and `integrations/*` is an ordinary Bun workspace.
Integrations have no special loader or privilege level. Create a package when its responsibility is
implemented; do not scaffold empty future packages.

Git, worktrees, and changes are fundamental. GitHub is not. Keep Git semantics explicit rather
than inventing a generic version-control framework. Do not create a universal provider API for
unrelated issue, build, and agent operations.

## Where to start reading

| To understand | Read |
| --- | --- |
| A change: its record, its steps, what is done to it | `changes`, `change-workflow`, `change-operations` |
| Its code | `repositories` |
| Its terminals: the process, the screens, the pane | `terminal-host`, `terminals`, `ui-terminal` |
| Its agents, and what they are given | `agents`, `integrations/<harness>`, `scripts-and-prompts` |
| Outside systems | `integrations/*` |
| The page, and the server behind it | `ui-corvi`, `ui-file-browser`, `client`, `apps/web`, `apps/server` |
| What everything shares | `contracts`, `configuration`, `markdown`, `principles`, `shell` |

## Ownership

| Owner | Owns | Does not own |
| --- | --- | --- |
| `contracts` | Shared IDs, decoded values, request/response/event schemas and transport declarations | Services, I/O, global state, native imports, every package's internal types |
| `markdown` | A Markdown file's YAML frontmatter and body, parsed totally; the field-spec shape document kinds declare their fields in, and edits of one field that keep the rest as written | Any document kind's fields, validation or rendering |
| `principles` | A design principle's or decision's file (`summary`, `from` with `because`, an optional `context`), the graph of them (references across both types, reasons left out, cycles, the reading-order tree) and the Level 0 map | Where the files are read from, their editor, or the check script (`scripts/principles.ts`) |
| `configuration` | Validated configuration snapshots, workspace selection, precedence and updates | Integration execution or a mutable singleton configuration object |
| `changes` | Change invariants, persistence, archive location and reopening, plan/notes documents, shelves and associated metadata | Git commands, terminals, provider calls, HTTP or dashboard cards |
| `repositories` | Repository facts, branches, worktree and clone operations, safety assessment, diffs, commits and captured work (patches) | Corvi change-directory policy, persisted changes, GitHub calls or widgets |
| `blood` | The Blood compiler: its one version and checksums, finding or downloading it, running it | The Blood code, and what else its builds need |
| `terminal-host` | The process that owns the ptys and outlives the server, its wire protocol, and the server's end of its socket (start, adopt, drive) | Windows, changes, agents, screens; any other workspace package, but for the build |
| `terminals` | The vocabulary shared by server and page (the CSI u sequences a terminal cannot encode, the command option names, the pure window presenters), and the session bridge a page's socket drives (host connection, server screens, snapshots) | Agent conversation identity, change transitions or notifications policy |
| `agents` | Corvi-facing session identity, supported capabilities, prompts, status, the transcripts port and the layer over every harness's store (each store, and where its harness keeps its sessions, is that harness's own); and the harness contract (`@corvi/agents/harnesses`) the implementations in `integrations/<harness>/harness` fulfil; it names no harness (`bun run boundaries` checks it) | A provider's SDK types or the assumption that every agent is a terminal |
| `scripts-and-prompts` | Script and prompt files and their vocabularies, scope precedence, placeholder rendering, delivery to terminal sessions | Terminal/session mechanics, change lifecycle, HTTP handlers or JSX |
| `change-workflow` | A change's own workflow (its step graph, pointer and history), workflow templates and workflow steps: parsing, the one validator, the moves and edits, the agent's guide text, and scope discovery of the files | Phases, launching or messaging agents, HTTP, or the canvas |
| `change-operations` | Create/provision/complete/cancel, multi-repository operations, overview aggregation and script and prompt orchestration | Vendor CLI/HTTP encoding, storage primitives, JSX or HTTP responses |
| `integrations/*` | External authentication, transport, decoding and provider-specific operations | Change lifecycle policy, HTTP handlers for Corvi, or rendering cards |
| `client` | Named network operations, decoding, cancellation and transport failures | Backend implementation imports or application startup |
| `ui-corvi` | The Corvi UI in the page: the app shell, the change pages, dashboard, settings, wizard, workflow, editors and the integrations' client halves; the page's stylesheet and the host contract the desktop app implements; a slot for the change's terminal | The terminal pane (it declares the slot; the app fills it), the bundle, fonts and the HTML |
| `ui-file-browser` | A file browser for the page: a tree over roots given as file providers, its keyboard model, menu, dialogs, address bar, filter, icons and stylesheet, and an in-memory provider | Where files live, what a row means to the host (marks, extra menu entries, templates, icons, the delete question), and the leader keys (the host passes or adds them) |
| `ui-terminal` | The terminal pane in the page: the xterm on a session's socket, its gestures (keys, mouse, clipboard, drops, menu, find, links), kitty images, the overlays and the cheat sheet | Windows and tabs, which session a page shows, where an upload is stored, the app's fonts and preferences (the page passes them in) |
| Applications | Concrete wiring, hosting, native capabilities and presentation | Duplicated domain rules |

Configuration receives integration setting definitions through composition; it does not import
all integrations. Persisted provider metadata has a named owner and codec. Removing the plugin
host must not remove notes, tickets, settings, or other included functionality.

## Dependency graph

`A -> B` means A imports B. These are allowed categories, not a requirement to depend on every
listed package. Manifests declare only actual dependencies.

```text
contracts -> Effect schema/data utilities only
configuration -> contracts
changes -> contracts
repositories -> contracts
blood -> nothing
terminal-host -> blood (its build)
terminals -> contracts, configuration, terminal-host
agents -> contracts, markdown
scripts-and-prompts -> contracts, markdown, terminals
change-workflow -> contracts, markdown
shell -> contracts
change-operations -> contracts, configuration, changes, repositories, terminals, agents
integrations/* -> contracts, configuration, shell, relevant capability APIs, change-operations/ports
integrations/<harness>/harness -> agents, contracts
client -> contracts
apps/server -> change-operations, capabilities, integrations, contracts, client
ui-* -> contracts, client, its own capability's browser entrypoints, React
apps/web -> client, contracts, changes, terminals, scripts-and-prompts, agents, change-workflow, markdown, ui-*
apps/desktop -> web's public host contract, contracts, configuration
apps/desktop-blood (Corvi's window in Blood) -> blood, configuration, terminal-host
```

### The actual graph

The rules above are what is **allowed**; this is what **is**: every workspace, its imports
(solid; an edge another path implies is left out) and its **runtime edges** (dashed): a workspace
reaching another by path, such as starting its process or serving its build. A runtime edge is
declared as `runtime` on the workspace's rule in `architecture.json`, and `bun run boundaries` checks
both directions.

<!-- graph:begin (generated by `bun run graph --write`; do not edit) -->

```mermaid
flowchart LR
  subgraph apps["Applications"]
    android["@corvi/android"]
    cli_and_mcp["@corvi/cli-and-mcp"]
    desktop["@corvi/desktop"]
    desktop_blood["@corvi/desktop-blood"]
    server["@corvi/server"]
    server_blood["@corvi/server-blood"]
    web["@corvi/web"]
  end
  subgraph packages["Capabilities"]
    agents["@corvi/agents"]
    blood["@corvi/blood"]
    change_operations["@corvi/change-operations"]
    change_workflow["@corvi/change-workflow"]
    changes["@corvi/changes"]
    client["@corvi/client"]
    configuration["@corvi/configuration"]
    contracts["@corvi/contracts"]
    markdown["@corvi/markdown"]
    principles["@corvi/principles"]
    repositories["@corvi/repositories"]
    scripts_and_prompts["@corvi/scripts-and-prompts"]
    shell["@corvi/shell"]
    terminal_host["@corvi/terminal-host"]
    terminals["@corvi/terminals"]
    test_support["@corvi/test-support"]
    ui_corvi["@corvi/ui-corvi"]
    ui_file_browser["@corvi/ui-file-browser"]
    ui_terminal["@corvi/ui-terminal"]
  end
  subgraph integrations["Integrations"]
    antigravity["@corvi/antigravity"]
    antigravity_harness["@corvi/antigravity-harness"]
    azure_devops["@corvi/azure-devops"]
    claude["@corvi/claude"]
    claude_harness["@corvi/claude-harness"]
    github["@corvi/github"]
    jira["@corvi/jira"]
    opencode["@corvi/opencode"]
    opencode_harness["@corvi/opencode-harness"]
    pi["@corvi/pi"]
    pi_harness["@corvi/pi-harness"]
  end
  subgraph tests["Tests"]
    integration_tests["@corvi/integration-tests"]
    server_suite["@corvi/server-suite"]
  end
  android --> blood
  android --> contracts
  cli_and_mcp --> client
  cli_and_mcp --> configuration
  desktop --> web
  desktop_blood --> terminals
  server --> antigravity_harness
  server --> azure_devops
  server --> change_operations
  server --> change_workflow
  server --> claude_harness
  server --> client
  server --> jira
  server --> opencode_harness
  server --> pi_harness
  server --> principles
  server --> scripts_and_prompts
  server_blood --> blood
  web --> ui_corvi
  web --> ui_terminal
  antigravity --> agents
  antigravity_harness --> agents
  azure_devops --> configuration
  azure_devops --> github
  claude --> claude_harness
  claude_harness --> agents
  github --> shell
  jira --> configuration
  jira --> shell
  opencode --> test_support
  opencode_harness --> agents
  pi --> test_support
  pi_harness --> agents
  agents --> contracts
  agents --> markdown
  blood --> test_support
  change_operations --> agents
  change_operations --> changes
  change_operations --> repositories
  change_workflow --> contracts
  change_workflow --> markdown
  changes --> contracts
  client --> contracts
  configuration --> contracts
  contracts --> test_support
  principles --> markdown
  repositories --> contracts
  scripts_and_prompts --> markdown
  scripts_and_prompts --> terminals
  shell --> contracts
  terminal_host --> blood
  terminals --> configuration
  terminals --> terminal_host
  ui_corvi --> agents
  ui_corvi --> change_workflow
  ui_corvi --> changes
  ui_corvi --> client
  ui_corvi --> principles
  ui_corvi --> scripts_and_prompts
  ui_corvi --> ui_file_browser
  ui_file_browser --> test_support
  ui_terminal --> terminals
  integration_tests --> antigravity
  integration_tests --> claude
  integration_tests --> cli_and_mcp
  integration_tests --> desktop
  integration_tests --> opencode
  integration_tests --> pi
  integration_tests --> server
  server_suite --> cli_and_mcp
  server_suite --> server
  server_suite --> server_blood
  desktop -. "the Linux launcher runs bin/corvi" .-> cli_and_mcp
  desktop -. "starts the server process (apps/server/src/server.ts)" .-> server
  desktop_blood -. "starts the server process (apps/server/src/server.ts) when none runs" .-> server
  server -. "builds the Android app, and installs it on a connected phone (apps/android/src/build.ts)" .-> android
  server -. "puts its bin on the panes' PATH" .-> cli_and_mcp
  server -. "runs its installer (install.ts) to apply an update" .-> desktop
  server -. "serves its built bundle (apps/web/dist)" .-> web
  server_blood -. "has its shipped subagent profiles in it (packages/agents/builtins)" .-> agents
  server_blood -. "has its shipped steps and templates in it (packages/change-workflow/builtins)" .-> change_workflow
  server_blood -. "its Blood code uses the window's YAML (apps/desktop-blood/core)" .-> desktop_blood
  server_blood -. "has its shipped scripts and prompts in it (packages/scripts-and-prompts/builtins)" .-> scripts_and_prompts
  claude_harness -. "points Claude Code at the plugin directory" .-> claude
  pi_harness -. "adds pi's Corvi extension (src) to every generated agent directory" .-> pi
```

<!-- graph:end -->

`shell` is the subprocess capability: any layer that runs a CLI may depend on it (repositories,
terminals, agents, change-operations, `integrations/*`, `apps/server`). The provider's environment,
limits and tracing stay with the host that constructs the Node implementation.

The browser application is built ahead of time into `apps/web/dist`, which `apps/server` serves
without importing it. The desktop host imports only `@corvi/web`'s public host contract.

Packages may use appropriate external libraries; OS implementations belong behind their owner's
adapter entrypoint. Applications may import Node built-ins directly — `apps/server` hosts the
process and the native capabilities, and `apps/desktop` is the Electron host — while `apps/web`
is browser-only and extracted packages keep OS implementations behind their owner's `node`
adapter entrypoint (`src/node/`). The checked graph records an application's right to Node as
`"node": true` on its rule (`architecture.json`). Backend capabilities can require existing
Effect platform services. Do not
create a catch-all `core`, `common`, or `utils` workspace to bypass ownership.

**Provider inversion:** when a change operation needs a provider-independent operation such as inspecting
or merging a pull request, define the narrow port under `change-operations/ports`. An integration implements
that port; the server supplies its Layer. A port entrypoint must not load the operations' implementations.
`change-operations` never imports a concrete integration. Agent-provider ports belong to `agents`, not to a
second agent model in `change-operations`.

An integration may depend on another integration's public capability when it genuinely builds on
that behavior. Record the specific edge in the checked graph and obtain approval; never introduce
a reverse edge or a blanket integration-to-integration exemption. Extract a shared capability only
when it represents a real concept, not merely to make a cycle disappear.

Desktop starts the server as a process boundary, not by importing the server application. Its
platform adapter implements the web app's host contract. Frontend features do not import integration
backend packages, including their types; shared public values belong in contracts.

## Remote access and remote workspaces

A server binds loopback only. **Remote access** is a second loopback listener that `tailscale
serve` publishes on the tailnet; the two listeners differ only in trust. The local listener is
tokenless — being on the loopback port is the authorization. The external listener requires a
paired device token on every `/api/*` request and WebSocket upgrade, as an `Authorization: Bearer`
header (the gateway and CLI) or an `HttpOnly`, `Secure`, `SameSite=Strict` cookie (the remote
page), with the two pairing routes (`/api/devices/pairing-codes/redeem` and `/api/devices/pair`)
reachable without one. Trust is a property of
the listener, not of the peer address: through `tailscale serve` every connection arrives from
`127.0.0.1`.

The local server is also the **single origin** for its page and its gateway to remote servers. A
workspace is **local** (a settings scope) or **remote** (a `remote` target on another server,
with a device token). The page keeps relative URLs; for a remote workspace they go to
`/remote/<source>/…`, which the gateway strips and forwards with the token, streaming SSE and
bridging the terminal WebSocket. The fan-in holds one subscription per remote workspace and
re-emits what it hears on the local bus under the `source` event, preserving the page's
single-`EventSource` design. The page only ever talks to a remote through the gateway; the token
never reaches it.

### Remote availability

The same subscription says whether the remote is reachable (`apps/server/src/remote-events`): an open
stream that keeps sending bytes is available, silence past a bound is not. The page applies what the
server publishes (`@corvi/contracts/availability`) and gates every remote client on it
(`packages/ui-corvi/src/app-root/sources/sourceOwner.ts`). The rules:

- A bound is on silence, never on the total duration of a healthy stream or of a mutation.
- One failed operation never makes a workspace unavailable; it only asks for a recheck.
- A failed write is never queued, retried or replayed.
- A client is bound to the **generation** of its target, which changes with `url`, `workspace` or
  `token`. A late write meant for the old target is refused rather than sent to the new one.
- The page orders snapshots by `(instance, revision)`, so an old server's answer is not taken for a
  new one.

Because two servers can mint the same change id, the browser identifies a change by
`(source, changeId)`: change lists are merged and tagged with their source, and change-scoped
reads, writes and terminal sockets route to the owning source. The network type is unchanged — a
remote client is `makeCorviClient({ baseUrl: "/remote/<id>" })`.

## Enforced package boundaries

- Use `workspace:*` dependencies, a committed lockfile, and a shared catalog for common versions.
- Export explicit public entrypoints. Do not export `./*`, expose every implementation through a
  root barrel, or add an export just because a test wants an internal function.
- Cross-package imports use package names. Ban relative/absolute source-path imports and
  TypeScript aliases that bypass exports. Apply the graph to type-only and dynamic imports too.
- Record allowed edges and external allowlists in the root `architecture.json`; `bun run boundaries`
  checks resolved imports against it and reports cycles, rules without packages, undeclared
  dependencies, deep imports, relative escapes, and forbidden built-ins.
- Check resolved dependencies for forbidden edges and cycles. Package manifests alone are not
  enforcement; hoisting can hide undeclared dependencies.
- Bundle browser entrypoints in tests and reject Node, PTY, backend and unintended integration
  runtime inputs. Smoke-test package resolution under Node and Electron's Node.
- Keep public interface/model entrypoints separate from adapters that load native modules.

Do not disable a failing rule without replacing its protection.

## Layout within a package

Group by concept rather than file kind or one file per operation:

```text
repositories/src/
  worktrees/
    service.ts
    model.ts
    errors.ts
    internal/
      git-worktrees.ts
      parse-worktrees.ts
  branches/
  status/
  node/
    layer.ts
```

A cohesive module may contain several related operations. Split when a distinct concept or
boundary becomes clearer, not to reach a file-count or line-count target. Tests may inspect
package-local implementation details without publishing them.

Browser code lives in `packages/ui-corvi/src`, grouped by feature: each directory keeps that
feature's views, state and request hooks, with its browser half under `client/`. Its server half is in
the like-named directory under `apps/server/src`, where there is one. `app-root` is the page's
composition root and holds what every feature draws from, `domain` the pure vocabulary they share, and
`integrations` the integrations' browser halves. A browser half imports a server module only with
`import type`; `bun run lint` enforces it.

A browser feature that stands on its own is a UI package, `packages/ui-<feature>`. It is browser-only
(`"browser": true` in `architecture.json`) and may depend on React, its own capability's browser
entrypoints, `contracts` and `client`, never on an application. What it needs from the page around it
comes in as props, and it has a test page of its own. One UI package does not import another:
`ui-corvi` declares a slot (`@corvi/ui-corvi/terminal-slot`) that `apps/web` fills with `ui-terminal`.
The exception is `ui-file-browser`, which depends on no `@corvi` package at all: `ui-corvi` imports it
directly, because a slot would have to carry all of its per-screen configuration.

`apps/desktop-blood` is the desktop window in Blood: six Blood packages, and `src`, the TypeScript that builds it and finds or
starts the server. A package uses only the ones that its row names:

| Package | What it is | Uses |
|---|---|---|
| `app` | The window: its pages and dialogs, what it asks the server, and the desktop's helpers | all |
| `editor` | A text that is edited: its lines, cursor, undo, finding, and how it is drawn | `look` |
| `workflow` | The drawing of a workflow, and what the pointer and the keys do to it | `look`, `core` |
| `terminal` | A terminal that runs: its pane, icons and symbols, keys, and connection to the server | `look`, `core` |
| `look` | Themes, icons, and the parts every screen is made of | none |
| `core` | What the window knows and decides, without drawing or I/O: the server's JSON as types, a workflow's edits, a Markdown file's blocks | none |

`editor`, `workflow` and `terminal` do not know the window. They keep their own state and answer with what they want done or
what they heard (`PadAsk`, `BenchSays`, `Said`); `app` does it, and says to the connections what a terminal wants (`Ask`). All but `core` share the namespace `corvi_desktop`, so a name needs no prefix, and what is not
`pub` stays inside its package. The folders of `app/src` are for people: Blood ignores them.

Inside `app` some parts work the same way without being a package: git (`files/git.blood`), files that are made, moved and
deleted (`files/placing.blood`), the tree (`files/tree.blood`), a feedback entry (`feedback/triage.blood`), and moving what
others name (`configuration/moving.blood`). Each has a structure of its own with its own methods, never the window's `Model`,
and answers with `WindowAsk`s, which `Model.do_asked` carries out. `test/parts.test.ts` holds them to that.

Without a server the window is over a made-up one (`app/src/sample`), for the pictures and the tests. It gets the window's
requests and answers them in the server's JSON, so there is one way through the window and no page knows which it has. A page
that reads something new gets its answer there; a test fails while a screen's question has none.

Blood cannot import `packages/contracts`, so `test/contracts.test.ts` compares each structure with its schema, and
`test/fields.test.ts` the fields of typed files. The news of the server that makes something old is an enum (`Topic` in
`core/news.blood`), compared with the server's names in the same way.

## Composition and execution

The server builds Layers, selects integrations for configured workspaces, supplies their ports,
and starts listeners and background work inside an application scope. Importing a package does
none of this. Use ordinary Effect Layers; no custom service-graph compiler is required.

**Complete a change:** a workflow reads the change, evaluates repository and provider readiness,
records progress, performs ordered provider steps, removes safe worktrees, stops the owned terminal,
and archives the change. Repositories receive concrete repository/worktree inputs, not the whole
Change. The workflow gets paths from the change owner. HTTP only decodes, invokes, and encodes;
the UI renders results and asks for confirmation.

**Run a script or a prompt:** a button or status-transition workflow invokes the same typed application
operation. Distinguish a process command, terminal input, agent prompt, and provider skill; do not
collapse them to `execute(string)`. Storage never triggers these operations implicitly. Retry,
failure, and duplicate handling require an explicit policy before status automation is implemented.

## Sessions and lifetimes

- An application owns configuration services, caches, integration instances, and background tasks.
- Workspace-specific credentials and configuration are explicit values or scoped service instances,
  never whichever workspace a browser most recently selected.
- A request or attachment owns its cancellation and acquired resources.
- A terminal session is distinct from its PTY/browser attachment. Detaching must not kill a host
  session intended to survive the application.
- An agent conversation has its own provider/session identity; its terminal association is optional.

Reattaching a live terminal, recreating a stopped process, and resuming an agent conversation are
separate operations, even where one button composes them.

## Integrations

Included integrations are statically composed. Per-workspace enablement and declarative action or
setting definitions remain useful, but do not require a universal contribution registry. Missing
optional integrations report their availability; they do not silently masquerade as empty data.

Third-party loading, public extension compatibility, dynamic client chunks, and hot replacement
are out of scope. Code hosted by another product, such as Corvi's agent reporters, is an integration
adapter; removing Corvi's plugin host does not mean removing that adapter.
