#!/usr/bin/env bash
# Install Chromium for the e2e and perf jobs (#1135): the browser first, then its system packages with retries.
#
# `npx playwright install --with-deps chromium` failed whole jobs when the apt mirror hiccuped (e.g. "Unable to locate
# package fonts-tlwg-loma-otf", exit 100, on PR #1162), before any test ran. Here:
#   1. The browser download (cached per Playwright version) must succeed, or the step fails.
#   2. The system packages (`install-deps`, apt) get PW_DEPS_TRIES tries of at most PW_DEPS_TIMEOUT seconds each, with
#      `apt-get update` and a pause between them.
#   3. If every try fails, the job goes on without them and prints a ::warning:: with the last apt error. The runner
#      image already ships Chrome's shared libraries, so what is missing is mostly fonts: a screenshot spec may then
#      go red, and that warning on the run says why.
# Worst case: 3 x 90 s + 2 x (5 s + 60 s of apt-get update) = 400 s, inside the callers' 8-minute step limit.
# Usage (from the repo root): bash .github/scripts/playwright-install.sh [browser]   (default chromium)
set -uo pipefail

browser="${1:-chromium}"
tries="${PW_DEPS_TRIES:-3}"
per_try="${PW_DEPS_TIMEOUT:-90}"
pause="${PW_DEPS_PAUSE:-5}"

if ! npx playwright install "$browser"; then
  echo "::error::npx playwright install $browser failed"
  exit 1
fi

log="$(mktemp)"
for ((i = 1; i <= tries; i++)); do
  timeout "$per_try" npx playwright install-deps "$browser" >"$log" 2>&1
  status=$?
  if ((status == 0)); then
    cat "$log"
    echo "playwright system deps installed (try $i of $tries)"
    exit 0
  fi
  cat "$log"
  echo "playwright install-deps $browser failed (try $i of $tries, exit $status)"
  if ((i < tries)); then
    sleep "$pause"
    timeout 60 sudo apt-get update -q >/dev/null 2>&1 || true
  fi
done

last="$(grep -E '^(E:|W:)|[Ee]rror' "$log" | tail -n 3 | tr '\n' ' ')"
echo "::warning::playwright system deps for $browser failed to install (apt, $tries tries); running without them. Screenshot specs may differ (missing fonts). Last error: ${last:-see the step log}"
exit 0
