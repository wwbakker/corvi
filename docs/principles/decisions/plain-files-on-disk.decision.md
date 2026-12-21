---
summary: "Corvi's configuration, changes and plans are inspectable Markdown and YAML files on disk, not rows in a database."
from:
  - id: simplicity
    because: "No database, sync layer or migration framework: the file system and git already store, version and diff them."
  - id: native-agent-based-development
    because: "Agents read and edit plain files natively, with the tools they already have."
  - id: local-reasoning
    because: "What Corvi will do is in a file a person can open, read and diff."
  - id: support-human-only-work
    because: humans can also read md files.
context: >
  Corvi runs on a developer's machine next to git checkouts; agents in its terminals work on files
  all day.
reviewed: 2026-12-18
---

Configuration files are Markdown with YAML frontmatter (or YAML), a change is a folder with its plan, and settings are a JSON file. Files are read fresh on every request, so an edit needs no restart.

## Trade-off

No queries across files or transactions: each reader walks and parses what it needs, which stays cheap only while the folders are small.

## Rules

- [Configuration](../../manual/configuration.md)
