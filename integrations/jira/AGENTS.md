# @corvi/jira

## Owns

Jira as a Corvi integration: the issue vocabulary and HTTP client (`src/jiraHttp.ts`,
`src/jira.ts`), the board/sprint/issue reads, the create/assign/sprint/transition flows, the
settings reads for its site and account, and the contributions the app composes
(issue card, wizard step, title source, description section, completion start step).

Settings arrive through the `Settings` capability. The site builders are pure over those values.

## Does not own

The application's runtime config object, the change store, or the web page. The client half of
the wizard/page lives in `@corvi/ui-corvi` (`packages/ui-corvi/src/integrations/jira/client.tsx`).

## Public entrypoints

- `@corvi/jira`: the integration and the contributions the app composes
- `./jira`: the flows and site vocabulary; `./jiraHttp`: the HTTP client; `./account`
