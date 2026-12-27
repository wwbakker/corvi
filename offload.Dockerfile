# What the tests run in with offload (docs/guides/testing.md). Built again only when what it copies changes, so copy
# only what a step needs.
FROM docker.io/oven/bun:1.4.5 AS bun
FROM docker.io/library/node:26.14.0-trixie
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx
# What Electron's binary links to, a screen for its window, what builds the terminal host, and what the tests call. Then
# what Chromium needs.
# Git is newer than Debian's own: before 2.48 a fetch does not learn the remote's default branch, which a test relies on.
RUN echo 'deb http://deb.debian.org/debian trixie-backports main' > /etc/apt/sources.list.d/backports.list \
 && apt-get update && apt-get install --yes --no-install-recommends git/trixie-backports \
      libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 xvfb xauth zsh lsof tmux clang libclang-rt-dev procps \
 && npx --yes playwright@1.65.2 install-deps chromium
USER node
RUN git config --global user.name test \
 && git config --global user.email test@example.com \
 && git config --global init.defaultBranch main
WORKDIR /home/node/corvi
# `bun install` makes the fonts, and the Electron install reads its own sources.
COPY --parents --chown=node:node package.json bun.lock bunfig.toml patches **/package.json apps/desktop/src apps/web/src/node packages/configuration/src ./
RUN bun install --frozen-lockfile && bun run electron:install && bunx playwright install chromium
# Leaves the compiler and its packages behind, for the build of the sources that are tested. Not Blood's workspaces: it
# renames those folders, which a container refuses for one that is in its image.
COPY --parents --chown=node:node packages/blood/src packages/terminal-host/host packages/terminal-host/src ./
RUN bun run build:host && rm -rf ~/.cache/blood/v1/ws packages/terminal-host/out
