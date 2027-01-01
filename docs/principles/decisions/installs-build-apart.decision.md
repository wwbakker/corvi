---
summary: "An install of Corvi builds with a compiler cache of its own, not with the one that all worktrees share."
from:
  - id: joy-and-craft
    because: "Somebody waits for an update, and nobody for most of what agents build."
  - id: simplicity
    because: "Settings that the compiler has are enough: Corvi keeps no cache of its own, and has nothing to keep right."
context: >
  Blood 0.0.30 has one cache for each user, that drops its oldest above a limit. A few worktrees in which agents build fill it, and
  an update then started from nothing.
reviewed: 2027-01-02
---

The price is the disk: what worktrees built already is built once more for the install. The settings are `installSettings` in
`packages/blood/src/node/blood.ts`.

Blood's job slots, which all builds of a user share too, stay shared. With slots of its own an install was slower while agents
built (53 s and not 43 s, in each of four pairs of runs): the shared ones hold the other builds back too.

**Boundary.** Only what an update does: installing the app, and building the Android app that is offered to phones. Running and
trying a checkout (`app:run`, `app:try`) share the cache with the other builds of that checkout.
