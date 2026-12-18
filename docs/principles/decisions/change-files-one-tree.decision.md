---
summary: "The Files tab shows a change as one tree with its repositories as folders, composed in the browser; the server keeps a root per checkout."
from:
  - id: joy-and-craft
    because: "Choosing a repository before seeing its files is a needless click, and hides that a change is one piece of work."
  - id: local-reasoning
    because: "A checkout (git's listing, git's answer to what a delete loses) and the change folder (the disk's) follow different rules; one server root mixing them would hide which apply."
context: >
  A change's checkouts sit in its folder under the repository's basename, so names cannot clash. Git
  listings run per folder, and the change folder is polled every few seconds while a checkout is
  read again only when its git status moves.
reviewed: 2026-12-18
---

| Decision | Reason and boundary |
| --- | --- |
| A tree path is a root and a path in it, converted in one module | `packages/ui-corvi/src/integrations/review/changeTree.ts`. Everything past it, and every request, names the root. |
| The server moves and copies between two roots of one change (`toRoot`) | The page could only copy text, file by file, losing images and file modes. Between two changes nothing goes. |
| Each folder refreshes on its own root's news | One value for the whole tree would list every open checkout folder through git on every poll. |
