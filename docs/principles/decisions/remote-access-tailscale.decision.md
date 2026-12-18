---
summary: "Another machine reaches Corvi through Tailscale and a paired device token; the server never binds a network interface itself."
from:
  - id: simplicity
    because: "Tailscale owns the network and its encryption, so Corvi keeps no TLS, exposure or network-auth stack of its own."
  - id: local-reasoning
    because: "Trust keys on the listener, not the peer address: what a request may do follows from which listener it came in on."
context: >
  Corvi runs on a developer's own machines. A device token grants full access as the owning user —
  the trust the loopback listener already has.
reviewed: 2026-12-18
---

The server never binds a network interface: an off-by-default external loopback listener is published with `tailscale serve`, and a paired device token authenticates it. A device token grants full access as the owning user — the same trust the loopback listener already has; read-only and per-workspace scopes are deferred, not designed away. The local server stays the page's single origin and acts as the gateway to remote workspaces (`/remote/<source>/…`), so the token and the page's origin stay server-side. Trust keys on the listener, not the peer address.

## Rules

- [Architecture: remote access and remote workspaces](../../guides/architecture.md#remote-access-and-remote-workspaces)
- [Configuration: local and remote access](../../manual/configuration.md#local-and-remote-access)
