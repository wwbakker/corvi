---
summary: "Internal APIs are replaced freely, without compatibility layers; a user workflow changes only deliberately, and safety never."
from:
  - id: innovation
    because: "Sweeping internal changes must stay cheap, so no internal API is kept for compatibility."
  - id: simplicity
    because: "Legacy fields and shims in the main code cost every later reader; a migration that runs once costs less."
context: >
  Corvi has a handful of users, all close to its development; their configuration files and changes
  on disk are the data worth migrating.
---

Internals break freely. A user-visible workflow may change, and occasionally break, when that makes the design simpler, but deliberately: named in the plan before implementation. Safety (the user's data, files and running processes) is never traded. Explicitly remove obsolete behavior and its tests. Migrate user and configuration files when reasonable, rather than reading old shapes forever.
