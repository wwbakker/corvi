# What the tests run in with offload (docs/guides/testing.md). Built again only when what it copies changes, so copy
# only what a step needs.
FROM docker.io/oven/bun:1.5.0 AS bun
FROM docker.io/library/debian:trixie
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx
# What builds Corvi, and what the tests call.
# Git is newer than Debian's own: before 2.48 a fetch does not learn the remote's default branch, which a test relies on.
# It brings a newer libcurl, so what that is built with is of the same age.
RUN echo 'deb http://deb.debian.org/debian trixie-backports main' > /etc/apt/sources.list.d/backports.list \
 && apt-get update && apt-get install --yes --no-install-recommends -t trixie-backports git curl libcurl4-openssl-dev \
 && apt-get install --yes --no-install-recommends \
      ca-certificates zsh lsof procps pkg-config clang libclang-rt-dev libc6-dev \
 && useradd --create-home corvi
USER corvi
RUN git config --global user.name test \
 && git config --global user.email test@example.com \
 && git config --global init.defaultBranch main
WORKDIR /home/corvi/corvi
COPY --parents --chown=corvi:corvi package.json bun.lock bunfig.toml **/package.json ./
RUN bun install --frozen-lockfile
# Leaves the compiler and its packages behind, for the build of the sources that are tested. Not Blood's workspaces: it
# renames those folders, which a container refuses for one that is in its image.
COPY --parents --chown=corvi:corvi packages/blood/src packages/terminal-host/host packages/terminal-host/src ./
RUN bun run build:host && rm -rf ~/.cache/blood/v1/ws packages/terminal-host/out
