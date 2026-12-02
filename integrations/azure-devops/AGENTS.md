# @corvi/azure-devops

## Owns

Azure DevOps as a Corvi integration: the `az` client (`src/azure.ts`), pipeline and build reads
(`src/pipelines.ts`), deployable builds and deployments (`src/server.ts`), deploy conventions
and settings (`src/deploySettings.ts`), and the environment names its settings declare
(`src/env.ts`). It contributes the pipelines card, the deployments page, their routes, and the
summary facts.

Settings resolve through the `Settings` capability and `@corvi/configuration/settings`; the
pipeline naming conventions and the wire schemas live in
`@corvi/contracts/integrations/azure-devops`, shared with the web half.

## Does not own

The application's config file (settings arrive through the `Settings` capability as bags and
declared environment variables) or the git/GitHub side: pull-request numbers and repository
branches come from `@corvi/github/client` over the recorded integration-to-integration edge.

## Public entrypoints

- `@corvi/azure-devops`: the integration (`IncludedIntegration`) and its contributors
  (`azureDevopsSummaryContributor`, …)
- `@corvi/azure-devops/server`: `deploy`, `serviceList`, `serviceDeployments`, `mainBuild`,
  `versionsFor`, `pipelineBranches`, build helpers
- `@corvi/azure-devops/widget`: `pipelineItems`, `pipelineRows`, `runState` — the card's rows.
- `@corvi/azure-devops/pipelines`: `activeRuns`, `pipelineFacts`, `versionInLines`, `pipelineSource`,
  …
- `@corvi/azure-devops/azure`, `@corvi/azure-devops/deploySettings`

## Dependencies

`@corvi/contracts`, `@corvi/configuration`, `@corvi/github` and `@corvi/shell`. No Node
built-ins — path text runs through `@corvi/contracts/paths` — and no application imports.

## Verification

`bun run typecheck`, `bun run lint`, `bun run boundaries`, `bun run test`.
