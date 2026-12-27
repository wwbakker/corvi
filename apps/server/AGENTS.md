# @corvi/server

## Owns

HTTP, SSE and WebSocket hosting, and the backend composition: the capability layer
(`src/capabilities/**`), the feature modules (`src/change`, `src/dashboard`, `src/devices`,
`src/harnesses`, `src/settings`, `src/terminals`, `src/workspace`, `src/wizard` server halves), and
the included integrations (`src/integrations/**`: their server halves and the contract dispatch that exposes
them).

`src/gateway` is the local server's reverse proxy to a remote workspace's server: it resolves
`/remote/<source>/…` from the config, strips the prefix, injects the remote's device token,
streams HTTP and SSE, and bridges the terminal WebSocket. It adds no auth of its own — it sits
behind the same origin guard and, on the external listener, the same device-token authorizer. It
drops the browser's Origin/Referer/Sec-Fetch-* on the way out (the remote's own guard would
reject the local page's origin), refuses a redirect the remote tries to send it, and bounds the
WebSocket bridge's buffering.

`src/remote-events` is the event fan-in: it holds one SSE subscription per configured remote
workspace (with its device token), re-emits what it hears on the local bus under the `source`
envelope, reconnects with a bounded backoff, and reconciles from the settings write.

`src/devices` owns device identity, pairing and token authentication. Pairing has two faces: the
`pairing-codes/redeem` route returns the raw token for the gateway/CLI, and `pair` puts it in the
HttpOnly cookie for the remote browser (which then bootstraps through `devices/session`). `src/remote-access` owns
the external listener's lifecycle: `src/server.ts` installs it and the settings write reconciles
it, so toggling remote access starts, stops or restarts the second loopback listener without a
process restart. It serves the same route table with an `authorize` hook that requires a device
token on every `/api/*` request, and on WebSocket upgrades, except the two pairing routes
(`pairing-codes/redeem` and `pair`); the local listener stays tokenless. A bind failure degrades
to local-only and is reported through
the settings view's `remoteAccessStatus`. `src/capabilities/gate.ts` is the one semaphore the
listener's reconcile and the Tailscale publish/unpublish routes share, so a click during a
settings save cannot interleave a `tailscale serve` command with the reconcile's.
`src/tailscale` publishes that loopback port with `tailscale serve` and reports the tailnet URL;
it never runs `off` on a 443 tree that also holds someone else's handler, refuses to displace a
mapping that is not ours, and tracks the port it published — persisting it in app state under the
state directory — so unpublish still finds it after the configured port moves and a restart still
recognizes its own mapping.

A workspace may be remote (`remote: { url, workspace, token }`) instead of a local settings
scope. `src/workspace` keeps the entry with the same per-item tolerance as any workspace and
masks both its device token and every declared extension secret at both read surfaces
(`GET /api/workspaces`, which shares the settings view's `redactSecrets`, and the settings view).
A save that hands the mask back keeps the stored token — but only while `remote.url` and
`remote.workspace` are unchanged; a changed target drops it and requires re-pairing. An omitted
token keeps it too, while `token: ""` clears it (`settings/server/remoteSecrets.ts`). The settings
page's pairing helper
(`POST /api/workspaces/pair-remote`) runs on the local server: it validates the url, redeems the
code on the remote through `@corvi/client` (never following a redirect) and answers with the
device, its raw token — which the editor stores in its draft — and the remote's workspace list.

`src/harnesses` holds the harness registry (`registry.ts`: the implementations from
`integrations/<harness>/harness`, the default first), which harnesses can run here and the default
that follows from it (`server/availability.ts`), resolves harness profiles and the settings-chain
defaults, has each implementation generate its pane's environment (pi's agent directory, the same
plan the page previews), serves the harness catalog, the harness-profile file/view API and the
harness-window route, and removes a change's generated tree when it is
archived. One resolver answers both a create and a reopen, so a subagent cannot be created under
one profile and started under another.

A change's phase is written by `PATCH /api/changes/:id` (`src/change/routes.ts`) in one conditional
write, onto the revision the server read for that request: a write that lands in between gives a 409
and no side effects. The first departure from `Ideation` records `startedAt` in that write, and moves
the linked ticket only after the write won. `startedAt` is what makes the ticket move happen once.

`src/files` is the one file API (`/api/files/{list,all,read,deletion,save,create,move,copy}` and
`DELETE /api/files`) over named roots (`@corvi/contracts/files`): a change's folder, one of its
checkouts, a workspace's own folder, and the shipped (builtin) files, read-only. `server/roots.ts`
resolves a root to a directory and its rules (fenced checkouts, read-only when finished or
builtin, git or disk listing); `server/confine.ts` keeps every path inside it (realpath, the
change's records and shelves, `.git`, links to checkouts); `server/read.ts` lists, reads and saves,
`server/place.ts` creates, moves and copies, and `server/remove.ts` assesses and deletes, announcing
what they changed (`server/common.ts` holds what they share). Answers: 404 nothing there, 409 taken or stale, 400 any other refusal.
The Files tab and the configuration pages read files only through it.

`GET /api/notices` (`capabilities/bus.ts`) is the stream of notifications for a client without a page, the
Android app. The event log is what counts: every ping and every new connection tells what is in it and was
not told yet. A notice the bus announces is only sent sooner. The id of a message holds what that client was
told, so nothing is kept here for each device. While somebody uses a page (`capabilities/desk.ts`: pages report it to `/api/desk`),
notices are held back; they follow once nobody did for two minutes.

`src/app-update` updates the installed Corvi, and builds the Android app with it when a device is paired
(`android.ts`, through `apps/android/src/build.ts`). `GET /api/android-app` offers that app and
`/api/android-app/file` sends it, but only when it was built from the checkout this server runs, before it
started: during an update the phone waits for the restart. A failed Android build does not fail the update.
`run-guard.ts` lets one update or install run at a time.

`src/voice` turns speech into text: `/api/voice/socket` hands the sound to the `whisper-stream` program and
sends back the words so far (`@corvi/contracts/voice`). The program is the Rust crate in `whisper-stream`,
which `bun run voice:setup` builds and puts in Corvi's data directory with a model. When it
changed, CI builds it on Linux and macOS and runs its `cargo test` on Linux. The server's own tests use a stand-in for it.

`src/migrations` converts what an earlier Corvi left on disk, so the rest of the code reads the
current shape only. `src/server.ts` runs the list (`list.ts`) before anything reads the data; the ids of
the ones done are `migrations` in the config file, and taking an id out runs that one again. To add one,
write `<date>-<name>.ts` and put it in the list. A migration:

- is safe to run twice, since a crash before the record is written repeats it;
- states the old shape and the new one itself, not through domain code that will change after it;
- leaves an item it cannot convert as it is and says so on stderr, and throws only on what is worth
  another try (a file that cannot be read or written);
- discards nothing the user wrote, and is not edited once it is on main: add another.

A development server on your own config runs a branch's migrations on your own data; use
`bun run sandbox:server`.

## Does not own

The browser application (that is `@corvi/web`), the desktop host, or the domain packages under
`packages/*`. Node built-ins are allowed anywhere in this application (rule `"node": true`), and
the failure/status mapping for every route lives at this boundary
(`src/capabilities/effect/http.ts`).

## Verification

`test/runtime-preload.ts` installs the test process's server runtime before any test file loads
(wired in the root `bunfig.toml`). Fixtures are in `test/helpers.ts`.
