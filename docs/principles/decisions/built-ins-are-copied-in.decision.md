---
summary: "What Corvi ships of configuration is only copied from: a workspace uses its own files, and a harness runs without any."
from:
  - id: simplicity
    because: "One place less to look in: no file hides a shipped one, no name is reserved, and what a workspace uses is what is in its folder."
  - id: plain-files-on-disk
    because: "What an agent is told is a file of yours, that you can read, edit and delete, and that no update changes behind you."
context: >
  Built-in files used to be the least specific place of every lookup, so that a workspace's copy hid
  them, a deleted copy brought them back, and an update changed how a workspace worked.
reviewed: 2026-12-29
---

| Decision | Reason and boundary |
| --- | --- |
| A new workspace is asked about, and gets them by default | Without them the first change has no workflow to follow. An empty workspace is a choice, not an accident. |
| Copies are made one at a time after that, and never over a file of that type and name | Two files of one name would make the name mean neither. To start over, delete yours and copy it again. |
| A harness is a choice by itself (`harness:<id>`) | Four files that said nothing but a program's name would be copied into every workspace, and a terminal must open also where nothing was copied. |
| Copies are not updated, and differences are not announced | The file is yours. An open copy says whether it differs, and is compared there; a list does not mark it, since most files are copies and there is nothing to do about it. |
| A missing prompt refuses, with an offer to copy it in | Falling back to the shipped text would be using a built-in after all. |

## Rules

- [Configuration: the built-in files](../../manual/configuration.md#the-built-in-files)
- [Configuration: harnesses and harness profiles](../../manual/configuration.md#harnesses-and-harness-profiles)
