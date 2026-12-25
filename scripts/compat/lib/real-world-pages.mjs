/**
 * What each page of a real app shows when Inspa runs it: opened in a browser through Inspa's own address for the app, as
 * a frame does, and looked at. A route that answers 200 (`probeRoutes`) can still be blank, or an error the framework draws.
 */
import { chromium } from "playwright";

/** Why a page is not what it should be, or null. `seen` is what {@link lookAtPages} read off it. */
export function judgePage(seen) {
  if (seen.failed) return seen.failed;
  if (seen.status !== null && seen.status >= 400) return `HTTP ${seen.status}`;
  if (seen.overlay) return `shows an error: ${seen.overlay.slice(0, 160)}`;
  if (!seen.text.trim() && !seen.drawn) return "blank";
  return null;
}

/** Runs in the page: its words, whether it draws anything else, and the framework's own error window. */
function readPage() {
  const roots = [...document.querySelectorAll("nextjs-portal, vite-error-overlay")].map((el) => el.shadowRoot).filter(Boolean);
  const error = roots.map((r) => r.querySelector("[data-nextjs-dialog], .message")).find(Boolean);
  const drawn = [...document.querySelectorAll("img, svg, canvas, video, input, button")].some((el) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1;
  });
  return { text: document.body?.innerText ?? "", drawn, overlay: error?.textContent?.replace(/\s+/g, " ").trim() ?? "" };
}

/** Each route as `{ route, ok, error }`. `url` is the editor's; the app's address behind Inspa is asked of it. */
export async function lookAtPages({ url, routes, timeoutMs = 120_000, log = () => {} }) {
  const { appUrl } = await (await fetch(new URL("/api/health", url))).json();
  if (!appUrl) return [];
  const browser = await chromium.launch();
  const out = [];
  try {
    for (const route of routes) {
      const page = await browser.newPage();
      let seen;
      try {
        const answer = await page.goto(new URL(route, appUrl).href, { waitUntil: "load", timeout: timeoutMs });
        // Something on it, or ten seconds of nothing: an app may still be asking for its data.
        await page.waitForFunction(() => document.body?.innerText.trim(), null, { timeout: 10_000 }).catch(() => undefined);
        await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
        seen = { status: answer?.status() ?? null, ...(await page.evaluate(readPage)) };
      } catch (err) {
        seen = { failed: String(err.message ?? err).split("\n")[0] };
      }
      await page.close();
      const error = judgePage(seen);
      out.push({ route, ok: error === null, error });
      log(`${route} ${error === null ? "shows its page" : `FAILED (${error})`}`);
    }
  } finally {
    await browser.close();
  }
  return out;
}
