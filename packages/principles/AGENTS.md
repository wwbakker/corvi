# @corvi/principles

## Owns

The design principles and decisions as files say them and as a reader walks them. A
`*.principle.md` is a root; a `*.decision.md` follows from principles or other decisions (`from`:
each a reference and its `because`). Either may say what was true when it was made (`context`).
One file's shape (`parsePrincipleFile`, `principleFields`, `decisionFields`), both types merged as one
namespace (`mergePrincipleFiles`), the graph over them (`buildPrincipleGraph`: references resolved
across both types, what is wrong — a reason left out, a decision with no parent, a cycle — what is worth a look —
an ambiguous name, a `context` not `reviewed` for a year, given today — and the reading-order
tree, each node under its first parent), and the Level 0 map (`formatPrincipleMap`).

## Does not own

Where the files are read from (the server's configuration sources, `scripts/principles.ts` for the
repository's `docs/`), their editor (`@corvi/ui-corvi`), or Corvi's own principles
(`docs/principles/`).

## Public entrypoints

- `@corvi/principles/model`: `parsePrincipleFile`, `mergePrincipleFiles`, `principleFields`,
  `decisionFields`, `isoDate`, `PrincipleNode`, `PrincipleLink`, `PrincipleKind`, `PrincipleFileInput`
- `@corvi/principles/graph`: `buildPrincipleGraph`, `scopedResolver`, `PrincipleGraph`,
  `GraphNode`, `PrincipleEdge`, `TreeRow`, `Resolve`
- `@corvi/principles/map`: `formatPrincipleMap`

## Dependencies

`@corvi/markdown`. Pure and browser-safe: the server, the page and the check
script build the same graph from their own reads.

## Verification

`bun test packages/principles`, and `bun run principles --check` for the repository's own tree.
