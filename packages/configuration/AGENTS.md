# @corvi/configuration

## Owns

The configuration vocabulary and the settings precedence chain.

- `./config`: workspaces, settings, the resolved config and the config file's shape
- `./devices`: the device vocabulary. `./node/devices` generates codes and tokens, hashes tokens, and
  compares them in constant time
- `./settings`: `resolveSetting` (environment variable > workspace > global > fallback) and the
  readers the settings page locks fields with. A `secret` setting is the exception: its variable is a
  fallback, not an override. Variable *names* are the app's (`ENV_OVERRIDES`)
- `./workspaces`: which workspace a change belongs to, and the one enablement rule: the workspace's
  `extensions` list over the global one, no list meaning all of them
- `./node`: paths, product identity and platform facts

## Does not own

Reading and writing the config file, path defaults, migrations, the runtime snapshot, or
integration execution. The app's workspace server does the file I/O, builds `ENV_OVERRIDES`
from the product's identity, and refills the one snapshot the runtime holds.
