---
summary: "A configuration file's type is its double extension (`.script.md`, `.subagent.md`, `.workflow.yaml`, …) and nothing else; no folder name has meaning."
from:
  - id: plain-files-on-disk
    because: "Configuration is files, so a file must say what it is."
  - id: simplicity
    because: "One rule — the extension — replaces a folder layout per kind; files can be organized freely."
  - id: joy-and-craft
    because: "Each type gets its own icon, its own \"New…\" template and its own editor in the file browser."
context: >
  Corvi reads scripts, prompts, harness and subagent profiles, workflow steps and templates, and
  design principles and decisions, from the shipped files, each workspace's folder, and each
  checkout.
reviewed: 2026-12-18
---

A file's identity is its path in its root without the type extension; a reference names it by its name, its path, or a prefixed key (`workspace:`, `repository:<repo>:`, `builtin:`), and a move rewrites what names it.

## Rules

- [Configuration: the Configuration view](../../manual/configuration.md#the-configuration-view)
