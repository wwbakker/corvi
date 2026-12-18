# @corvi/contracts

## Owns

Canonical shared boundary values: branded IDs, decoded records, request/response schemas
used by more than one package or across the server/client boundary, the tagged failure
vocabulary the transport mapper reads, the request-scoped `Workspace` tag, the capability tags
an effect may require, and the surface shapes an included integration declares.

## Does not own

Services, I/O, application rules, status-code mapping, or any package's internal types. Pure
data utilities and Effect tags; no Node, Bun, or native imports. HTTP mapping stays at the
transport boundary.

## Public entrypoints

- `@corvi/contracts/paths`: `AbsolutePath`
- `@corvi/contracts/changes`: `Change`, phases, `ChangeId`, repository link values
- `@corvi/contracts/api`: `RepositoryView` and the change record/page wire schemas
  (`ChangeWireSchema`, summary, cards, tabs, widgets, repo states, text, settings view — including
  the external listener's `RemoteAccessStatus` — workspaces, and the remote-workspace pairing
  helper: `PairRemoteWorkspaceRequest`/`Response` and `RemoteWorkspaceRef`)
- `@corvi/contracts/devices`: the persisted device record, the hash-free `DeviceView`, the
  pairing create/redeem request and response schemas, and the cookie-only pair and session shapes
- `@corvi/contracts/tailscale`: the external listener's Tailscale publication status
  (`available`, `running`, `dnsName`, `publishedUrl`, `error`, and `blocked` — `mixed` or
  `conflict` — when 443 cannot be published)
- `@corvi/contracts/events`: the event names and the `source` envelope a remote workspace's
  events are multiplexed under on `/api/events`
- `@corvi/contracts/config`: the config file and resolved-config schemas, workspace ids/names,
  remote workspaces (`RemoteWorkspace`: url, remote workspace id, device token), the devices
  paired to this server, and the remote-access setting
- `@corvi/contracts/errors`: the tagged failures (`NotFoundError`, `BadRequestError`,
  `ConflictError`, `InternalError`, `CliError`, `DecodeError`, `TooManyRequestsError`),
  `CorviError`, `isCorviError`, `formatError`
- `@corvi/contracts/instance`: the discovery record (`InstanceRecord`, carrying the external
  listener's `remoteUrl` when remote access is on)
- `@corvi/contracts/workspace`: the request-scoped `Workspace` tag (`corvi/Workspace`)
- `@corvi/contracts/capabilities`: the capability tags (`Shell`, `Cache`, `Settings`, `Bus`,
  `ExtensionStore`, `Changes`, `GitFacts`), `swr` / `invalidate` (the `Cache` use helpers, with
  `Cache` required), `ExtensionStoreShape`, `Result`, and the
  `Capabilities` / `Startup` unions; `Workspace` is re-exported here too
- `@corvi/contracts/integration`: what an included integration declares (`IncludedIntegration`,
  `Card`, `Page`, `ChangeTab`, `DashboardWidget`, `WizardStep`, `ExtensionSetting`, routes) and
  the overview contributor shapes (`TitleSource`,
  `SummaryContributor`, `DescriptionSection`, `NamedContribution`)
- `@corvi/contracts/pane-role`: `PaneRole` (a change's pane or a workspace orchestrator's),
  `paneRoleOf` (read from a pane's environment), `paneRoleVariables` (its inverse, which the
  server writes) and `PANE_ROLE_VARIABLES` (every role variable, for a scrub). It has no imports: pi carries a byte-for-byte copy
  (`integrations/pi/src/pane-role.ts`), pinned by `tests/integration/app/relayParity.test.ts`.
- `@corvi/contracts/config-files`: the typed configuration files — the types and their extensions
  (`typeOf`, `identityOf`, `pathForIdentity`), and the configuration API's wire schemas: a root's
  index, the references to a path, and a move that rewrites them
- `@corvi/contracts/files`: the file API's roots (`FileRootRef` — a change folder, a checkout, a
  workspace's folder, the shipped files (one flat, read-only folder) — with `rootQuery`/`rootFromQuery`, its query form) and
  its wire schemas: listings, quick open, file content, save, create, move and copy (each within a
  root, or to another of the same change), placement and the deletion assessment; and the change folder's own paths, `isChangeRecord`/`isChangeShelf`,
  one rule for the server that refuses them and the Files tab that offers nothing it would refuse
- `@corvi/contracts/display`: `ago`, `worst`
- `@corvi/contracts/settings-view`: `Settings`, `SettingsView`
- `@corvi/contracts/integrations/*`: the provider wire schemas both halves decode
  (`azure-devops` — including the pipeline naming conventions — `github-issues`, `jira`,
  `leftovers`, `review` — its status, commit and diff shapes; its files are `files` now)

## Dependencies

`effect` (schema/data utilities) only. See the [architecture guide](../../docs/guides/architecture.md)
for the dependency graph and [API design](../../docs/guides/api-design.md) for schema rules.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`.
