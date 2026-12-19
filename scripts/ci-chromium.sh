#!/usr/bin/env bash
# Install Playwright's Chromium, or only its system packages, on a CI runner:
#
#   scripts/ci-chromium.sh install --with-deps chromium
#   scripts/ci-chromium.sh install-deps chromium
#
# Some runners have had no Ubuntu package source at first: `apt-get update`, which Playwright runs
# itself, then lists only the other sources, and none of the packages is found. So this setup step is
# tried three times, and says which sources the runner has when it fails. Tests are never retried.
set -u

for attempt in 1 2 3; do
  bunx playwright "$@" && exit 0
  echo "playwright $*: attempt $attempt failed; this runner's package sources:"
  grep -rhE '^(deb|URIs|Suites|Enabled)' /etc/apt/sources.list /etc/apt/sources.list.d 2>/dev/null || echo "(none)"
  cat /etc/apt/apt-mirrors.txt 2>/dev/null || true
  if [ "$attempt" -lt 3 ]; then sleep 20; fi
done
exit 1
