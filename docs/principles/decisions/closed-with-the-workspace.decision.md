---
summary: "A project is open or closed, and the server that hosts its workspace keeps which, in its settings and not in `PROJECT.md`."
from:
  - id: plain-files-on-disk
    because: "The workspace's settings are a file already, and one list in it says all there is to say."
  - id: projects-are-folders
    because: "`PROJECT.md` travels to other computers, where the same project can be open."
context: >
  Projects could be archived, as a field of their record. An archived one still had a page and its changes stayed among the others,
  and with a shared project one computer archived it for all.
reviewed: 2026-12-30
---

| Decision | Reason and boundary |
| --- | --- |
| A closed project is out of everything, with its changes | It is for work you are not at. What is half out of sight still asks for attention. |
| It is the same on every device that looks at the workspace, and not a preference of one window | Schedules, pickup and sharing stop too, and the server does those. |
| Closing ends its terminals, after one question | An agent that works on out of sight would be the worst of both. |
| Closing writes nothing in the project's folder, but for one last commit | Opening brings all of it back. A project whose record does not read can be closed too. |
| Only opening and closing change the list; a save of the settings does not | A window with an old draft would otherwise open or close projects unseen. |
| Events keeps those of closed projects | It is a history, and it would have holes. |

The list is `closedProjects` of a workspace, in `apps/server/settings`; closing is `apps/server/server/src/closing.blood`.

## Rules

- [The interface: open and close a project](../../manual/interface.md#open-and-close-a-project)
