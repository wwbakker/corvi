---
summary: "A container gives a session another system to run on, with the change's files and the user's agent state in it; it is not a boundary around the agent."
from:
  - id: native-agent-based-development
    because: "An agent in a container is the user's agent: it logs in as they do, resumes the session it wrote, and calls Corvi like any pane."
  - id: simplicity
    because: "Every path keeps the name it has on the worker, so nothing Corvi sets for a pane has to be translated."
context: >
  People want a change to build and run on a system that is not their desktop's (another
  distribution, pinned tools), and to keep a project's programs off their machine. Confining an
  agent is a different wish, with different rules. The agent programs release almost daily, and the
  one in an image and the one on the machine write the same state directory.
reviewed: 2026-12-21
---

| Decision | Reason and boundary |
| --- | --- |
| One **container per session**, run by `docker` or `podman` under the worker's pty, removed with the session and with the worker | The terminal, its output ring and its status parsing are the same as on the host. A starting worker removes containers an earlier one left; it does not reattach. |
| The **change's directory** is mounted at its own path, read and write; the session runs as the worker's **user** | A file edited inside is the file the review shows, owned by the user. Orchestrator, developer and reviewer may be in different environments and still work on one checkout. |
| The **home directory** inside is an empty one of the session's own; of the real home only what each agent program names as its state (`stateOnMachine`), and what the profile declares, is mounted | The agent is logged in and its sessions are where the host resumes them by id, while the rest of the home (keys, other tools' files) is not there by accident. |
| **Corvi's command line** comes from the worker's checkout, read only, and reaches the API through a **unix socket** the worker forwards (`CORVI_URL=unix:…`) | A container cannot reach its worker's loopback. The socket follows the server when it restarts on another port. |
| A **container profile** is a file that names an image or has a Containerfile as its body, with mounts, ports and the names of its variables; none named is the built-in, Corvi's own Containerfile (Node, git, a shell, and the workspace's agent programs at the **versions the machine has**) | An agent program is the image's to have, and running one is the main reason to pick a container. It writes the same state as the machine's own, so an older one must not take turns with a newer: the versions are written into the built text, and the rule that names an image by its text builds it again on an upgrade. One that cannot be installed says so in its place, never another version. The values of a profile's variables are secrets in the settings file, never in the profile: the page sees a mask ([container profiles are files](./container-profiles-are-files.decision.md)). |
| A session's variables are **Corvi's and the profile's**, never the worker's own | The image's `PATH` is the base; the command line is put in front of it inside. A profile's variable is passed by name, so its value is in no process's argument list. |

**Not a boundary.** A session in a container can write the change's files, use the user's login for
its agent program, and ask Corvi's API for anything a pane may ask: it carries no token of its own,
and where it may run is not something it is kept from changing. Git still runs on the worker for
Corvi's own reads. Isolation (a token per session, a placement a session cannot widen, git inside the
container) is future work, and nothing here should be read as providing it.

**Known limits.** Tried by hand with Podman on Linux; Docker was not. The argument list, the mounts
and the socket are tested against a stand-in runtime, and the tests against a real one are skipped
where none answers, as in CI. A unix socket in a bind mount does not work with Docker Desktop on
macOS. Build output ignored by git is shared between the host and a container of one worker; give a
profile its own directory for it when the systems differ.

## Rules

- [A worker holds the sessions](./worker-host.decision.md)
