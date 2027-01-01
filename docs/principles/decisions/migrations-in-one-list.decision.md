---
summary: "What an earlier Corvi left on a machine is converted once, at server start, by an ordered list of migrations; the config file records which are done."
from:
  - id: migrations-not-shims
    because: "A conversion done on every read is a shim that never ends; one that ran is over, and the readers know one shape."
  - id: plain-files-on-disk
    because: "The record is a list of names in the config file, next to the data it is about, that a person can read and edit."
context: >
  Five conversions existed, each its own way: a flag in the config file, or code in the path of every
  read. Corvi changes its files often, and several branches add conversions at the same time.
  Later 1.2 GB of homes of a sandbox and of containers was still there, long after both features were gone.
reviewed: 2027-01-01
---

A migration is named by its date and what it does, not numbered, so two branches do not claim the same
number. One that fails is tried again at the next start, and the server starts anyway: a tool that
refuses to open over one file it could not convert is worse than one that does not show it.

There is no way back, no checksum and no dry run: `config.json.bak` is the config file from before, and
a migration never discards what it cannot convert.

The exception is what only an earlier Corvi read. It is removed, by its name: no code of today knows it, so nothing else ever
would. Where it can hold work, the user is asked before such a migration is made, and told on each computer what it deleted.

## Trade-off

Old data that arrives after its migration ran (a restored backup, a changes root added later) is not
converted, until its name is taken out of the record.

## Rules

- `apps/server/AGENTS.md`, where it says what `src/migrations` does
