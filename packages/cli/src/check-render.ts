/**
 * The render half of the check pass (#444, RN-11): after the agent writes, open the page the run was made on in the
 * screenshot browser, wait for the app's hot update, screenshot it (kept under `.inspa/check/`, git-ignored) and report
 * what the page did: an uncaught error blocks (the agent is sent back once), a console error or a sideways overflow is
 * advice. A page that can't be opened says so in a non-blocking finding (core's check pass adds it); it never fails a step.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { sharedScreenshotBrowser, type CheckRenderer } from "@inspa/core";
import type { CheckFinding } from "@inspa/protocol";

/** Wait for the dev server's hot update after the agent's write before looking (ms). */
const SETTLE_MS = 800;

/** Null when no screenshot browser is ready (nothing is downloaded or started for a check). */
export function pageRenderer(root: string, pageUrl: string, frame: string): CheckRenderer | undefined {
  const browser = sharedScreenshotBrowser();
  if (browser.getStatus().state !== "ready") return undefined;
  return {
    async render(input) {
      const b = await browser.launch();
      try {
        const page = await b.newPage({ viewport: { width: 1280, height: 800 } });
        const findings: CheckFinding[] = [];
        page.on("pageerror", (e) =>
          findings.push({ kind: "console", message: `Uncaught error: ${String(e.message).split("\n")[0]}`.slice(0, 200), frame, blocking: true }),
        );
        page.on("console", (m) => {
          if (m.type() === "error")
            findings.push({ kind: "console", message: `Console error: ${m.text().split("\n")[0]}`.slice(0, 200), frame, blocking: false });
        });
        await page.goto(pageUrl, { waitUntil: "load" });
        await page.waitForTimeout(SETTLE_MS);
        if (await page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1")) {
          findings.push({ kind: "overflow", message: "The page now scrolls sideways at 1280 px.", frame, blocking: false });
        }
        const rel = join(".inspa", "check", `${Date.now().toString(36)}-${input.attempt}.png`);
        await mkdir(join(root, ".inspa", "check"), { recursive: true });
        await page.screenshot({ path: join(root, rel), fullPage: false });
        return { shots: [{ frame, size: "1280×800", path: rel.split("\\").join("/") }], findings: findings.slice(0, 10) };
      } finally {
        await b.close();
      }
    },
  };
}
