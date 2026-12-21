# @corvi/client

## Owns

Named network operations for browser consumers, by domain: requests, canonical schema decoding, and
classified transport failures. The server uses the same client for its calls to a remote server.

## Does not own

Backend implementation imports, application startup, caching or React state, or URL construction
by callers (`api<T>(path)`-style generics are not part of the API).

## Public entrypoints

- `@corvi/client`: `makeCorviClient`, with one namespace per domain, and `makeWireClient` for
  extension-local shapes. A failed request is a `ClientError` with its status; a network failure has
  no status and says the server was unreachable.

## Invariants

- Requests and responses are validated with the canonical contract schemas, so server and client
  cannot disagree silently.
- Browser-safe: no Node or native imports.
