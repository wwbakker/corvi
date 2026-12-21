# @corvi/shell

## Owns

The shell capability:

- `.`: the `Shell` tag and its shapes. `run` requires `Workspace`, because the environment comes from
  the request's workspace
- `./node`: `makeNodeShell(options)`: one process per call, a shared concurrency gate, a timeout that
  kills the child (a call may name its own bound), and the host's environment policy passed in
- `./cli`: what every caller of a CLI shares. `withShell` is the one reader of the optional `Shell` and
  `Workspace` services: a package with no process fallback gets a 127 `CliError`

## Does not own

Which environment a child gets, how long a CLI may run, how many may run at once, or what the
product's variables are called. The host constructs the node shell with those policies
(`apps/server/src/capabilities/shell.ts`) and provides the `Shell` layer; `Workspace` and the failure
vocabulary live in `@corvi/contracts`.
