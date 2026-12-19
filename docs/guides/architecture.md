# Architecture

Status: accepted and implemented. The layout below is the workspace as checked;
`bun run boundaries` enforces the declared graph. The [design principles and decisions](../principles/README.md)
record scope and rationale.

## Structure

Corvi is a modular application around a change, its repositories, terminals, and agents.
Capabilities own coherent domains. Workflows compose capabilities into application behavior.
Integrations implement external-system behavior. Applications assemble, expose, and present it.

```text
apps/
  server/                 HTTP/SSE/WebSocket hosting and backend composition
  web/                    the page's composition: the Corvi UI with the terminal in its slot, and its build
  desktop/                Electron host and native platform adapter
packages/
  contracts/              shared boundary schemas and values
  markdown/               Markdown frontmatter and body, shared by document kinds
  principles/             design principles and decisions: one node's file, their graph, the map
  configuration/          configuration and workspace resolution
  changes/                change records, lifecycle rules, documents and storage
  repositories/           Git repositories, branches, worktrees and local review
  terminals/              terminal sessions, windows and attachment
  agents/                 Corvi-facing agent-session capabilities
  scripts-and-prompts/    scripts and prompts from files, delivered to terminal sessions
  shell/                  subprocess execution capability
  workflows/              application operations and their required provider ports
  client/                 typed network operations for browser consumers
  ui-corvi/               the Corvi UI: the change pages, dashboard, settings, wizard and workflow
  ui-terminal/            the terminal pane: the page's xterm over a terminal socket
  ui-file-browser/        a generic file browser over named roots, knowing nothing of Corvi
integrations/
  github/                 pull requests, issues, checks and stacks
  jira/                   Jira issues and transitions
  azure-devops/           pipelines, builds and deployments
  pi/                     pi's agent-state reporter (runs inside pi)
  opencode/               opencode's plugin: reporter, subagent relay, inbox (runs inside opencode)
  antigravity/            agy's plugin: reporter hooks, subagent relay, Corvi's MCP server
  claude/                 Claude Code's plugin: reporter hooks, subagent relay, Corvi's MCP server
  <harness>/harness/      that harness's Corvi side (@corvi/<harness>-harness): its
                          HarnessImplementation, built-in profiles, transcripts and launch
```

Each harness integration has two halves. The program side (`integrations/<harness>/src`) runs
inside the program and depends on nothing. The Corvi side (`integrations/<harness>/harness`) runs
in the server and implements the harness contract from `@corvi/agents/harnesses`. The server's
registry (`apps/server/src/harnesses/registry.ts`) lists the implementations, the default first,
and everything else asks it.

All entries under `apps/*`, `packages/*`, and `integrations/*` are ordinary Bun workspaces once
extracted. Integrations have no special loader or privilege level. Create packages when their
responsibility is implemented; do not scaffold empty future packages. The agent reporters
(`integrations/pi`, `integrations/opencode`, `integrations/antigravity`) are ordinary workspace
packages too, even though they run inside their agent rather than in Corvi's server:
`bun run extension:install:pi`, `bun run extension:install:opencode` and
`bun run extension:install:antigravity` symlink them into the agent's plugin directory, in the
shape that agent's loader resolves.
Their only dependency is type-only on their agent's SDK (agy's, which is hooks, and opencode's
have none and use Node's built-ins only), and they speak the reporter protocol stated in
docs/manual/terminals.md.

Git, worktrees, and changes are fundamental. GitHub is not. Keep Git semantics explicit rather
than inventing a generic version-control framework. Do not create a universal provider API for
unrelated issue, build, and agent operations.

## Ownership

| Owner | Owns | Does not own |
| --- | --- | --- |
| `contracts` | Shared IDs, decoded values, request/response/event schemas and transport declarations | Services, I/O, global state, native imports, every package's internal types |
| `markdown` | A Markdown file's YAML frontmatter and body, parsed totally; the field-spec shape document kinds declare their fields in, and edits of one field that keep the rest as written | Any document kind's fields, validation or rendering |
| `principles` | A design principle's or decision's file (`summary`, `from` with `because`, an optional `context`), the graph of them (references across both types, reasons left out, cycles, the reading-order tree) and the Level 0 map | Where the files are read from, their editor, or the check script (`scripts/principles.ts`) |
| `configuration` | Validated configuration snapshots, workspace selection, precedence and updates | Integration execution or a mutable singleton configuration object |
| `changes` | Change invariants, persistence, archive location and reopening, plan/notes documents, shelves and associated metadata | Git commands, terminals, provider calls, HTTP or dashboard cards |
| `repositories` | Repository facts, branches, worktree operations, safety assessment, diffs, commits and captured work (patches) | Corvi change-directory policy, persisted changes, GitHub calls or widgets |
| `terminals` | The vocabulary shared by server and page (the CSI u sequences a terminal cannot encode, the command option names, the pure window presenters); the terminal host process; and the session bridge a page's socket drives (host connection, server screens, snapshots) | Agent conversation identity, change transitions or notifications policy |
| `agents` | Corvi-facing session identity, supported capabilities, prompts, status, the transcripts port and the layer over every harness's store (each store, and where its harness keeps its sessions, is that harness's own); and the harness contract (`@corvi/agents/harnesses`) the implementations in `integrations/<harness>/harness` fulfil; it names no harness (`bun run boundaries` checks it) | A provider's SDK types or the assumption that every agent is a terminal |
| `scripts-and-prompts` | Script and prompt files and their vocabularies, scope precedence, placeholder rendering, delivery to terminal sessions | Terminal/session mechanics, change lifecycle, HTTP handlers or JSX |
| `change-workflow` | A change's own workflow (its step graph, pointer and history), workflow templates and workflow steps: parsing, the one validator, the moves and edits, the agent's guide text, and scope discovery of the files | Phases, launching or messaging agents, HTTP, or the canvas |
| `workflows` | Create/provision/complete/cancel, multi-repository operations, overview aggregation and script and prompt orchestration | Vendor CLI/HTTP encoding, storage primitives, JSX or HTTP responses |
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
terminals -> contracts, configuration
agents -> contracts, markdown
scripts-and-prompts -> contracts, markdown, terminals
change-workflow -> contracts, markdown
shell -> contracts
workflows -> contracts, configuration, changes, repositories, terminals, agents
integrations/* -> contracts, configuration, shell, relevant capability APIs, workflows/ports
integrations/<harness>/harness -> agents, contracts
client -> contracts
apps/server -> workflows, capabilities, integrations, contracts, client
ui-* -> contracts, client, its own capability's browser entrypoints, React
apps/web -> client, contracts, changes, terminals, scripts-and-prompts, agents, change-workflow, markdown, ui-*
apps/desktop -> web's public host contract, contracts, configuration
```

### The actual graph

The rules above are what is **allowed**; this is what **is**: every workspace, its imports
(solid, transitively reduced: an edge another path implies is left out) and its **runtime
edges** (dashed): a workspace reaching another by path rather than by import, such as starting
its process, serving its build or reading its files. A runtime edge is declared as `runtime`
(target → how) on the workspace's rule in `architecture.json`. `bun run boundaries` fails on a
path into another workspace that is not declared there, and on a declaration with no path left.
`bun run graph` prints this graph (`--json` as data), and `scripts/test-run.ts --affected`
selects tests from its import edges ([testing](testing.md)): a runtime edge says what the running
application reaches, not what a workspace's own tests reach.

<!-- graph:begin (generated by `bun run graph --write`; do not edit) -->

```mermaid
flowchart LR
  subgraph apps["Applications"]
    cli_and_mcp["@corvi/cli-and-mcp"]
    desktop["@corvi/desktop"]
    server["@corvi/server"]
    web["@corvi/web"]
  end
  subgraph packages["Capabilities"]
    agents["@corvi/agents"]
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
    terminals["@corvi/terminals"]
    test_support["@corvi/test-support"]
    ui_corvi["@corvi/ui-corvi"]
    ui_file_browser["@corvi/ui-file-browser"]
    ui_terminal["@corvi/ui-terminal"]
    workflows["@corvi/workflows"]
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
  end
  cli_and_mcp --> client
  cli_and_mcp --> configuration
  desktop --> web
  server --> antigravity_harness
  server --> azure_devops
  server --> change_workflow
  server --> claude_harness
  server --> client
  server --> jira
  server --> opencode_harness
  server --> pi_harness
  server --> principles
  server --> scripts_and_prompts
  server --> workflows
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
  terminals --> configuration
  ui_corvi --> agents
  ui_corvi --> change_workflow
  ui_corvi --> changes
  ui_corvi --> client
  ui_corvi --> principles
  ui_corvi --> scripts_and_prompts
  ui_corvi --> ui_file_browser
  ui_file_browser --> test_support
  ui_terminal --> terminals
  workflows --> agents
  workflows --> changes
  workflows --> repositories
  integration_tests --> antigravity
  integration_tests --> claude
  integration_tests --> cli_and_mcp
  integration_tests --> desktop
  integration_tests --> opencode
  integration_tests --> pi
  integration_tests --> server
  desktop -. "the Linux launcher runs bin/corvi" .-> cli_and_mcp
  desktop -. "starts the server process (apps/server/src/server.ts)" .-> server
  server -. "puts its bin on the panes' PATH" .-> cli_and_mcp
  server -. "runs its installer (install.ts) to apply an update" .-> desktop
  server -. "serves its built bundle (apps/web/dist)" .-> web
  claude_harness -. "points Claude Code at the plugin directory" .-> claude
  pi_harness -. "adds pi's Corvi extension (src) to every generated agent directory" .-> pi
```

<!-- graph:end -->

`shell` is the subprocess capability: any layer that runs a CLI may depend on it (repositories,
terminals, agents, workflows, `integrations/*`, `apps/server`). The provider's environment,
limits and tracing stay with the host that constructs the Node implementation.

The browser application is built ahead of time: `bun run build:web` bundles `apps/web/src/main.tsx`
(the Corvi UI from `packages/ui-corvi` with the terminal from `packages/ui-terminal` in its slot)
into `apps/web/dist`, and `apps/server` serves that directory (`CORVI_WEB_DIST` names another one).
The server does not import the web application, and the desktop host imports `@corvi/web`'s
public host contract (`./host`, `./chrome`, re-exported from `@corvi/ui-corvi`) rather than
reaching into its sources.

Packages may use appropriate external libraries; OS implementations belong behind their owner's
adapter entrypoint. Applications may import Node built-ins directly — `apps/server` hosts the
process and the native capabilities, and `apps/desktop` is the Electron host — while `apps/web`
is browser-only and extracted packages keep OS implementations behind their owner's `node`
adapter entrypoint (`src/node/`). The checked graph records an application's right to Node as
`"node": true` on its rule (`architecture.json`). Backend capabilities can require existing
Effect platform services. Do not
create a catch-all `core`, `common`, or `utils` workspace to bypass ownership.

**Provider inversion:** when a workflow needs a provider-independent operation such as inspecting
or merging a pull request, define the narrow port under `workflows/ports`. An integration implements
that port; the server supplies its Layer. A port entrypoint must not load workflow implementations.
Workflows never import a concrete integration. Agent-provider ports belong to `agents`, not to a
second agent model in workflows.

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
`127.0.0.1`. The capabilities live in `apps/server`: `src/devices` (identity, pairing, token
hashing, the request authorizer), `src/remote-access` (the listener's lifecycle), `src/tailscale`
(publishing it as a `serve` mapping and reporting the URL), `src/gateway` and `src/remote-events`.
The last two are the page's way to a remote server, described next.

The local server is also the **single origin** for its page and its gateway to remote servers. A
workspace is **local** (a settings scope) or **remote** (a `remote` target on another server,
with a device token). The page keeps relative URLs; for a remote workspace they go to
`/remote/<source>/…`, which the gateway strips and forwards with the token, streaming SSE and
bridging the terminal WebSocket. The fan-in holds one subscription per remote workspace and
re-emits what it hears on the local bus under the `source` event, preserving the page's
single-`EventSource` design. The page only ever talks to a remote through the gateway; the token
never reaches it.

### Remote availability

The per-workspace event subscription is also the **availability owner** (`src/remote-events`). An
open stream that keeps sending bytes — event frames or the server's heartbeat comments — means
the workspace is reachable; silence past a bound means it is not. The bounded checks
(`src/remote-events/model.ts`, constructed by the entrypoint and injectable in tests) are a time
to the response headers, a time to the stream's first byte, and a maximum silence between bytes —
never a total-duration timeout on a healthy stream. The owner publishes one snapshot per change
(`@corvi/contracts/availability`): `checking`, `available`, or `unavailable` with a fixed reason
(`notFound`, `refused`, `unanswered`, `unreachable`, `authentication`, `configuration`,
`stalled`). The three transport reasons are separate because each names a different remedy — a
name that does not resolve is DNS, an address that refuses is nothing published there, one that
never answers is a machine that is off — and `capabilities/network.ts` reads the socket code out
of the failure `fetch` wraps it in. A random per-target `generation`
changes whenever `url`, `workspace` or `token` changes (never derived from the credential), and a
per-target `revision` plus a random per-process `instance` order snapshots. A consumer establishes
the instance from an authoritative read (a fresh page, or the snapshot it fetches after
reconnecting) and applies events only for that instance and a newer revision; an event naming an
unestablished instance is an old server's frame and triggers a snapshot re-read rather than being
accepted as a new epoch.

`GET /api/remotes/availability` serves the whole map; `POST /api/remotes/:source/availability/retry`
asks for one coordinated check (a healthy stream is left untouched, and repeated asks share one
attempt); the `availability` event carries the same map on the page's existing stream. The gateway
reports only transport- and auth-level observations to the owner, and those at most request a
recheck — a single failed operation never classifies a workspace, and an operation error from the
remote is not whole-source offline. Retries are health reconnects: a failed write is never queued
or replayed. The gateway's own waits are the same kind: a read (GET/HEAD) has a response-header
bound — except the subagent `await`/`next` long polls, which are parked by design and answer only
when they have something — a WebSocket handshake has a deadline, and a mutation or command has no
total-duration bound at all (`src/gateway/server/timeouts.ts`). The bounds come from the
entrypoint: an invalid or non-positive environment value falls back to the named default.

The page side of the same ownership is one **availability owner per sources provider**
(`packages/ui-corvi/src/app-root/sources/sourceOwner.ts`): it holds the map, re-reads the snapshot after its
stream reconnects, and builds every remote client and wire on a gate that refuses a send unless
that source is `available` (the local source is never gated). A capability is bound to the target
**generation it was acquired for** and cached by `(source, generation)`, so an unmount flush or a
queued window action that captured an old target is refused as `stale-target` without reaching
the new one; the hooks re-acquire on a generation change, and the workspace wire's identity also
changes on recovery so a page re-reads in place without a remount. The window store captures the
generation for each read and queued action and passes it to the transport, so no isolation rule
depends on the timing of a React effect.

Because two servers can mint the same change id, the browser identifies a change by
`(source, changeId)`: change lists are merged and tagged with their source, and change-scoped
reads, writes and terminal sockets route to the owning source. The network type is unchanged — a
remote client is `makeCorviClient({ baseUrl: "/remote/<id>" })`. Contracts carry the shared
shapes: the device record and pairing schemas, the Tailscale publication status, the `source`
event envelope, and the config's `remoteAccess`, `devices` and `RemoteWorkspace`. `@corvi/client`
adds the `workspaces.pairRemote` operation the settings editor calls — the local server performs
the outbound redeem through the same client and returns the token for the draft — and the server's
`src/workspace` keeps the remote entry with the same per-item tolerance, masking its device token
and every declared extension secret at both read surfaces.

## Enforced package boundaries

Required as packages are extracted:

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

The checked graph (`architecture.json`, `scripts/architecture.ts`) enforces these rules for
extracted workspaces, with negative fixtures proving it rejects violations. Do not disable a
failing rule without replacing its protection; migrate enforcement with the package it protects.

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

Browser code lives in `packages/ui-corvi/src`, grouped by feature: `change-page`, `dashboard`,
`event-log`, `settings`, `terminals`, `wizard` and `workspace` each keep that feature's views, state and
request hooks together, with its browser half under `client/` (at the directory root for
`wizard`). Where a feature has vocabulary of its own, a `model.ts` beside the half re-exports
the contract it lives in, as `settings/model.ts` and `workspace/model.ts` do. The server half
sits in the like-named directory under `apps/server/src` where the feature has one — `settings/server`, `terminals/server`,
`dashboard/server`, `event-log/server`, `workspace/server` — and `change-page` and the wizard are answered by the
change capability (`apps/server/src/change/server`) instead. Add a deeper group once a
feature's browser half grows a second distinct concept, the way a package does above.
A browser feature that stands on its own moves into a UI package, `packages/ui-<feature>`
(today `ui-terminal`, the terminal pane, `ui-file-browser`, the file browser, and `ui-corvi`, the rest of the UI). A UI package is browser-only: no Node built-in in its
sources (`src/`) and no other workspace's Node entrypoint (`"browser": true` in
`architecture.json`, which `bun run boundaries` enforces and requires of every `packages/ui-*`).
Its test page's server may use Node. It may depend on React, its own capability package's browser
entrypoints, `contracts` and `client`; never on `apps/web` or another application, which compose
it. What it needs from the page around it (fonts, preferences, where a file goes) comes in as
props. One UI package does not import another: where `ui-corvi` shows a terminal it declares a slot
(`@corvi/ui-corvi/terminal-slot`) that `apps/web` fills with `ui-terminal`'s components, and its own
tests fill with a stub. The one exception is a generic component that depends on no `@corvi`
package at all: `ui-corvi` imports `ui-file-browser` directly, because its screens configure the
browser per screen (marks, menu entries, templates) and a slot would have to carry all of that. It has a test page of its own, so its browser tests run without the Corvi server and only
when it or what it depends on changes ([testing](testing.md)).
`app-root` is the page's composition root and holds the pieces every feature draws from —
navigation, icons, action menus. `domain` holds the pure vocabulary shared between features:
no I/O, no Effect, no ambient process. `integrations` holds the included integrations'
browser halves, `client.tsx` composing each `<name>/client.tsx`. The script that bundles the page ahead of time is
not browser code and stays with the app (`apps/web/src/node`). `bun run lint` enforces the half boundary:
a browser half may import a server module only with `import type`, which erases before the
bundle sees it.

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
separate operations. Their initial product scope remains a [decision gate](../principles/decisions/modular-application.decision.md#decisions-still-required-before-related-features).

## Integrations

Included integrations are statically composed. Per-workspace enablement and declarative action or
setting definitions remain useful, but do not require a universal contribution registry. Missing
optional integrations report their availability; they do not silently masquerade as empty data.

Third-party loading, public extension compatibility, dynamic client chunks, and hot replacement
are out of scope. Code hosted by another product, such as Corvi's agent reporters
(`integrations/pi`, `integrations/opencode`), is an integration
adapter; removing Corvi's plugin host does not mean removing that adapter.
