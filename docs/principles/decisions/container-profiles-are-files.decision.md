---
summary: "A container profile is a typed file (`<name>.container.md`, the Containerfile as its body) a workspace or a repository holds; its variables' values stay in the settings."
from:
  - id: typed-configuration-files
    because: "A profile is configuration a repository can ship with what it needs, so it is a file of its own type, found, named and edited as every other one is."
  - id: container-is-an-environment
    because: "Secrets stay in the settings file and reach the page masked: a file that may be committed names the variables, never their values."
  - id: simplicity
    because: "The body is the build's recipe and the file's folder its context, as a Containerfile beside its files always is; the image is named by the body's text, so an unchanged profile is never built twice."
context: >
  Profiles were entries under `containers` in the settings, edited in Settings › Workers. This
  repository's own tests failed in the default profile for want of Bun, Chromium and a newer git,
  which the repository knew and the settings did not.
reviewed: 2026-12-21
---

| Decision | Reason and boundary |
| --- | --- |
| A profile is an **`image`** or a **body**, never both; the body is built with the **file's own folder** as its context | `COPY` reads what lies beside the file, in the workspace or the checkout that holds it. The image's tag is the body's text, and a body that copies ends with a line naming its folder's files by their hash: a copied file's change is a new image, by the same one rule. |
| A **repository's** profile may not declare **mounts** nor take a **built-in's name** | Checking out a repository must not change what a change's containers see of the machine, nor which profile runs where none is named. A workspace's `default` hides the built-in, as every copy does. |
| `env` holds **names**; their values are one map per scope, **`containerVariables`**, by variable name | A value is set once for every profile that needs it, and a rename or move of a file loses none. A non-secret value is an `ENV` line. |
| A target names a profile by **reference**; a placement records the file's **key** | One that no single usable file answers is refused by name, never answered with another. The session reads the file it was placed with. |

## Rules

- [Configuration: container profiles](../../manual/configuration.md#container-profiles)
