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

One entrypoint per domain, named after it; `bun run outline packages/contracts/src` lists them. Not
obvious from the name:

- `./api`: the change record, its page and the settings view on the wire
- `./capabilities`: the tags an effect may require (`Shell`, `Cache`, `Settings`, `Bus`, …)
- `./integration`: what an included integration declares
- `./pane-role` and `./mcp-environment`: pi carries a byte-for-byte copy of each
  (`integrations/pi/src/`), pinned by `tests/integration/app/relayParity.test.ts`, so they have no
  imports
- `./files` and `./config-files`: the file API's roots and the typed configuration files. A move or copy
  stays within a root, or goes to another root of the same change. The rules for
  which paths are the change's own records live here, so the server that refuses them and the Files tab
  cannot differ
- `./integrations/*`: the provider shapes both halves decode

## Dependencies

`effect` (schema and data utilities) only. Schema rules are in [API design](../../docs/guides/api-design.md).
