---
summary: "What happens in Corvi is recorded by the server where it happens, as one JSON line per event in a file per day, kept for 30 days."
from:
  - id: plain-files-on-disk
    because: "An append-only text file can be read with any tool, and needs no database."
  - id: native-agent-based-development
    because: "Agents work while no window is open, so the log cannot depend on one, and an agent improving the process needs to read it. One that runs into what a failure left behind has only the log to learn of it: the answer went to who asked."
context: >
  The event stream of a client only says what to read again, and the server watches less when nobody is there.
  Several servers can share one state directory. A checkout that could not be removed was once traced through the
  transcript of an agent, because nothing else had the reason.
reviewed: 2026-12-30
---

The operation that does a thing records it, after it succeeded; recording is queued, and a log that
cannot be written fails nothing but itself. A failure is recorded when it leaves something that
someone can run into later. Only transitions are recorded, never heartbeats. How an
event notifies is a setting per kind, read when it happens, and is not part of the log.

## Trade-off

No queries: a read walks the days newest first and stops at its limit. An event can quote an agent's
last sentence, so the files are readable only by their user; prompts, answers and terminal output are
not stored.

## Rules

- [Events](../../manual/interface.md#events)
