---
label: Corvi's own (Node, git, a shell)
---
# What a `container` session runs in when it names no container profile (a workspace's own
# `default.container.md` hides this one): Node (which runs the `corvi` command line from the mounted
# checkout), git and a shell.
#
# No agent program is in it: a profile that runs one names an image, or has a Containerfile, that
# has it. A session runs as the worker's user, whatever that user is called here, so nothing below
# belongs to a user of the image.
FROM node:24-bookworm-slim

RUN apt-get update \
 && apt-get install --yes --no-install-recommends \
      bash ca-certificates curl git less openssh-client procps \
 && rm -rf /var/lib/apt/lists/*

CMD ["bash"]
