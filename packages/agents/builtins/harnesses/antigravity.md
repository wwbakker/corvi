---
label: Antigravity
harness: antigravity
---
The Antigravity CLI (`agy`) as you have it: everything from `~/.gemini` — your login, settings,
skills, plugins and MCP servers — plus Corvi's own plugin, which `bun run
extension:install:antigravity` links into `~/.gemini/config/plugins/corvi`. Corvi trusts the pane's directory for the session (`--settings`,
never saved). Only the model and effort are passed through (`--model`, and `--effort` for `low`,
`medium`, `high`, `xhigh` or `max`); other HarnessProfile settings are reported as warnings because
the Antigravity CLI does not act on them yet.
