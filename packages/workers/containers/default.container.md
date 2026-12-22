---
label: Corvi's own (Node, git, the agent programs)
---
# What a `container` session runs in when it names no container profile (a workspace's own
# `default.container.md` hides this one): Node (which runs the `corvi` command line from the mounted
# checkout), git, a shell and the agent programs.
#
# A session runs as the worker's user, whatever that user is called here, so nothing below belongs to
# a user of the image.
FROM node:24-bookworm-slim

RUN apt-get update \
 && apt-get install --yes --no-install-recommends \
      bash ca-certificates curl git less openssh-client procps \
 && rm -rf /var/lib/apt/lists/*

# The agent programs. Corvi writes the version this machine has into each `ARG CORVI_<HARNESS>_VERSION`
# line, in any profile that has one, and leaves it empty for a program that is not installed or that
# the workspace has turned off (Settings › Harnesses). The program here and the one on the machine
# write the same sessions and settings, so they are the same version, and an upgrade of one builds
# this image again. In a copy of this file, delete the `ARG` line of a program to leave it out.
#
# `install-agent <program> <version> <command>` runs the command that installs it. One that fails
# does not stop the build: a program that says so is left in its place, never another version.
RUN printf '%s\n' '#!/bin/sh' \
      '[ -n "$2" ] || exit 0' \
      'HOME="$(mktemp -d)"; export HOME' \
      'if sh -ec "$3" install-agent "$1" "$2" && says="$("$1" --version)" && printf "%s\n" "$says" | grep -qF -- "$2"; then rm -rf "$HOME"; exit 0; fi' \
      'rm -rf "$HOME" "/usr/local/bin/$1"' \
      'said="$1 $2 could not be installed when this image was built. To try again, close the sessions that use the image and remove it in Settings > Workers > Built images."' \
      'mkdir -p /usr/local/share/install-agent' \
      'printf "%s\n" "$said" | tee "/usr/local/share/install-agent/$1" >&2' \
      'printf "%s\n" "#!/bin/sh" "cat /usr/local/share/install-agent/$1 >&2" "exit 127" > "/usr/local/bin/$1"' \
      'chmod 755 "/usr/local/bin/$1"' \
      > /usr/local/sbin/install-agent \
 && chmod 755 /usr/local/sbin/install-agent

# The largest first and the most often released last: an upgrade builds from its own line on.
ARG CORVI_ANTIGRAVITY_VERSION
RUN install-agent agy "$CORVI_ANTIGRAVITY_VERSION" ' \
      arch="$(dpkg --print-architecture | sed s/amd64/x64/)"; \
      curl -fsSL "https://github.com/google-antigravity/antigravity-cli/releases/download/$2/agy_cli_linux_$arch.tar.gz" -o "$HOME/agy.tar.gz"; \
      tar -xzf "$HOME/agy.tar.gz" -C "$HOME" antigravity; \
      install -m 755 "$HOME/antigravity" /usr/local/bin/agy'

# One file for this processor; its npm package holds one for each kind.
ARG CORVI_OPENCODE_VERSION
RUN install-agent opencode "$CORVI_OPENCODE_VERSION" ' \
      arch="$(dpkg --print-architecture | sed s/amd64/x64/)"; \
      if [ "$arch" = x64 ] && ! grep -qw avx2 /proc/cpuinfo; then arch=x64-baseline; fi; \
      curl -fsSL "https://github.com/anomalyco/opencode/releases/download/v$2/opencode-linux-$arch.tar.gz" -o "$HOME/opencode.tar.gz"; \
      tar -xzf "$HOME/opencode.tar.gz" -C "$HOME" opencode; \
      install -m 755 "$HOME/opencode" /usr/local/bin/opencode'

ARG CORVI_PI_VERSION
RUN install-agent pi "$CORVI_PI_VERSION" 'npm install --global "@earendil-works/pi-coding-agent@$2"'

ARG CORVI_CLAUDE_VERSION
RUN install-agent claude "$CORVI_CLAUDE_VERSION" 'npm install --global "@anthropic-ai/claude-code@$2"'

# The version is the machine's: these do not look for a newer one (agy has no such variable), and a
# session's user cannot write where any of them is installed.
ENV DISABLE_AUTOUPDATER=1 OPENCODE_DISABLE_AUTOUPDATE=1 PI_SKIP_VERSION_CHECK=1

CMD ["bash"]
