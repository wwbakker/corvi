# @corvi/principles

## Owns

The design principles and decisions as files say them and as a reader walks them:

- `./model`: one file's shape and its fields, and both types merged as one namespace
- `./graph`: the references between them, what is wrong (a reason left out, a decision with no parent,
  a cycle), what is worth a look (an ambiguous name, a `context` not `reviewed` for a year), and the
  reading-order tree
- `./map`: the one-line-per-node map

## Does not own

Where the files are read from (the server's configuration sources, `scripts/principles.ts` for the
repository's `docs/`), their editor (`@corvi/ui-corvi`), or Corvi's own principles
(`docs/principles/`).

## Dependencies

`@corvi/markdown`. Pure and browser-safe, so the server, the page and the check script build the
same graph.

## Verification

`bun run principles --check` checks the repository's own tree.
