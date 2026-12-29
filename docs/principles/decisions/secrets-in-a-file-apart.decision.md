---
summary: "Secrets are in `secrets.json` beside the config file, for its owner alone, and not in the platform's keyring."
from:
  - id: plain-files-on-disk
    because: "Settings are read and printed all day, by people and agents, so what must not be printed cannot stand between them."
  - id: simplicity
    because: "One file works everywhere, also on a server without a desktop session; a keyring would need that file as well, for where there is none or it is locked."
context: >
  An agent printed a part of `config.json` to look at settings, and a device token was in its
  transcript. Agents run as the user, in the user's session, where an unlocked keyring answers them too.
reviewed: 2026-12-29
---

| Decision | Reason and boundary |
| --- | --- |
| Only the keeper of the settings knows of the file | Everything else works with the settings and their secrets as one, so a new secret setting needs no code. |
| The config file does not say that there is a secret | A mark there would be a second record, which can be wrong. The settings page shows which are set. |
| A device token is kept with its address | An edit of the config file by hand must not send the token to another server. |
| `config.json.bak` has no secrets, and `secrets.json` has no copy | A secret that was cleared is gone. Undoing a save does not bring it back. |

## Trade-off

The secrets are not encrypted on disk. This is worth rethinking when agents no longer run as the user.

## Rules

- [Configuration: credentials](../../manual/configuration.md#credentials)
