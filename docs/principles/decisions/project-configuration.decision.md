---
summary: "A project's folder is a place for configuration: over its workspace's, and under a repository's."
from:
  - id: projects-are-folders
    because: "Its folder is there already, holds plain files, and has a history."
  - id: typed-configuration-files
    because: "A file says what it is, so it works in one more place without a rule of its own."
context: >
  A workflow, prompt or profile for one subject had to be in the workspace, where every change saw it, or in a
  repository, where everyone who clones it did.
reviewed: 2026-12-31
---

| Decision | Reason and boundary |
| --- | --- |
| A repository's file wins over a project's, and a project's over the workspace's | A repository already won over the workspace: its files are committed with the code they are about. |
| The project's defaults are fields of `PROJECT.md`, not settings | They move with the project to another computer. Its page edits them under **Settings**, where each says which level its value is from. |
| Repositories cloned into the folder are not read | Their files are theirs, and a change with a checkout of them reads them there. |
| A script or a prompt says itself whether it is for changes, for projects or for both (`offeredIn`) | Which phases it is for said that by accident, and nothing could be for a project alone. The other types are of use in one of the two only, or are chosen for each already. |
| A project's agents have scripts and prompts, and no subagents | A subagent works on a change's checkouts, which a project does not have. |
| Changing the project of a change changes what it is offered, and nothing it has | A workflow is copied when it is attached. |

The places are in `apps/server/configuration/src`; a change is put in its project by `within` in `apps/server/changes/src/edits.blood`.

## Rules

- [Configuration: the configuration files](../../manual/configuration.md#the-configuration-files)
