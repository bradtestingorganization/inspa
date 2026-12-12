// Playwright's globalTeardown (playwright.config.ts, #1672): when an e2e run ends, say how to stop this worktree's
// leftover servers, so nobody reaches for `pkill` and kills a sibling worktree's run.
import { STOP_HINT } from "../scripts/stop-servers.mjs";

export default function stopHint() {
  console.log(`\n${STOP_HINT}`);
}
