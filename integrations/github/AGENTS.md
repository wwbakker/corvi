# @corvi/github

## Owns

GitHub's pull requests, checks and issues, as Corvi's first extracted provider integration:
the PR/checks card and summary contributor (`./`), the issues title source, description section
and completion/read step (`./issues`), and the `gh` client the rest of the app also uses for
merge readiness and merging (`./client`).

`./client` runs `gh`/`git` through the package's own `sh`/`shOrThrow`/`shSoft` over the `Shell`
capability (`src/shell.ts`), caches through the `Cache` capability, and reads repository facts
(branch base, remote default, content-in-main) through the `GitFacts` capability the host
provides. Every `gh` command goes through `src/rate-limit.ts` instead of `sh` directly: GitHub's
limit belongs to the token, so one seam owns the gate for the whole process.

A `gh` call costs at least one GraphQL point, so the token's budget is in practice a budget of
calls: the TTLs in `src/client.ts` (`PR_TTL`, `DETAILS_TTL`) and `src/checks.ts` exist to make
the page's several readers share one call, and they are the numbers to change when traffic has to
come down. When the gate is shut the surfaces say so rather than reading empty — a warn row for
the checks, `checks: "warn"` plus one fact for the overview, the sentence on the pull request
row.

## Does not own

The application's git layer or its git commands' environment; `apps/server` implements
`GitFacts` from `src/change/checkouts.ts` and provides it in `capabilitiesLayer`. The client halves
of the cards/issue UI live in `@corvi/ui-corvi` (`packages/ui-corvi/src/integrations/*/client.tsx`).

## Public entrypoints

- `@corvi/github`: the pull-request and checks integration; `./issues`: the issues integration
- `./client`: the `gh` client the rest of the app uses for merge readiness and merging
- `./checks`, `./widget`: the checks and the card's rows
- `./rate-limit`: the seam every `gh` call runs through
