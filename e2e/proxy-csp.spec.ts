// Playwright project `proxy-csp` (derived from this file, see e2e/projects.mjs): the spec starts its own
// `inspa` on a temp copy of the demo whose vite.config has the Inspa plugin taken out and strict headers put in.
//
// E2E for #1448: an app that refuses to be framed (`X-Frame-Options: DENY`, `frame-ancestors 'none'`) and runs
// only scripts with its nonce (`script-src 'nonce-...' 'strict-dynamic'`) renders in the canvas through the
// local proxy, its element is selectable, and the browser reports no CSP violation. The overlay runs under a
// fresh nonce of the proxy's (never the page's), and only the Inspa UI's own origin may frame the page. `inspa` says once what the
// proxy changed. The page's other directives reach the browser as the app sent them.
//
// Runs against a throwaway copy of examples/ledgerly (examples/.e2e-proxy-csp-<random>/, gitignored).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, removeDir, seedWorkspace, selectInApp, startInspa } from "./helpers";

const NONCE = "ZTJlUGFnZU5vbmNl";
const CSP = [
  "default-src 'self'",
  `script-src 'nonce-${NONCE}' 'strict-dynamic'`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let log: () => string = () => "";

/** The demo's vite.config without the Inspa plugin, with the strict headers and Vite's own nonce for its scripts. */
function strictConfig(source: string): string {
  const imported = /^import\s+(\w+)\s+from\s+["']@inspa\/vite-plugin["'];?[ \t]*\r?\n/m.exec(source);
  if (!imported) throw new Error("the demo's vite.config no longer imports @inspa/vite-plugin: update this spec");
  let out = source.replace(imported[0], "");
  const call = new RegExp(`\\b${imported[1]}\\(`).exec(out);
  if (!call) throw new Error("the demo's vite.config no longer calls the Inspa plugin: update this spec");
  let end = call.index + call[0].length;
  for (let depth = 1; depth > 0 && end < out.length; end++) {
    if (out[end] === "(") depth++;
    else if (out[end] === ")") depth--;
  }
  const after = /^\s*,\s*/.exec(out.slice(end));
  out = out.slice(0, call.index) + out.slice(end + (after ? after[0].length : 0));
  const define = /defineConfig\(\{/.exec(out);
  if (!define) throw new Error("the demo's vite.config no longer calls defineConfig({...}): update this spec");
  const at = define.index + define[0].length;
  const headers = JSON.stringify({ "X-Frame-Options": "DENY", "Content-Security-Policy": CSP });
  return `${out.slice(0, at)}\n  html: { cspNonce: ${JSON.stringify(NONCE)} },\n  server: { headers: ${headers} },${out.slice(at)}`;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-proxy-csp-");
  const config = join(tmp, "vite.config.ts");
  writeFileSync(config, strictConfig(readFileSync(config, "utf8")));
  git(tmp, "commit", "-q", "-am", "no Inspa plugin, strict headers", "--no-gpg-sign");
  seedWorkspace(tmp);
  const started = await startInspa(tmp);
  inspa = started.child;
  log = started.log;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("a strict-CSP app that refuses framing renders in the canvas through the proxy and is selectable", async ({ page }) => {
  test.setTimeout(180_000);
  const devUrl = /Dev server running at (http:\/\/\S+)/.exec(log())?.[1];
  expect(devUrl, log()).toBeTruthy();

  await test.step("the dev server itself sends the strict headers", async () => {
    const direct = await page.request.get(devUrl!);
    expect(direct.headers()["x-frame-options"]).toBe("DENY");
    expect(direct.headers()["content-security-policy"]).toBe(CSP);
  });

  const violations: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to (load|execute|frame)/i.test(m.text())) violations.push(m.text());
  });
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const target = app.getByRole("columnheader").first();
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));

  await test.step("the overlay ran under the page's nonce, and the page kept its other directives", async () => {
    const inPage = await app.locator("html").evaluate(() => ({
      nonce: (document.querySelector('script[src^="/__inspa/client.js"]') as HTMLScriptElement | null)?.nonce,
      runtimeSource: (window as unknown as { __INSPA__?: { runtimeSource?: boolean } }).__INSPA__?.runtimeSource,
    }));
    // A fresh nonce, not the page's: the page's nonce is never copied anywhere (#1627 review).
    expect(inPage.nonce).toMatch(/^[A-Za-z0-9+/=]{20,}$/);
    expect(inPage.nonce).not.toBe(NONCE);
    expect(inPage.runtimeSource).toBe(true);
    await expect(app.locator('[data-inspa-overlay="hover"]')).toBeAttached({ timeout: 15_000 });
    const proxyUrl = /through the Inspa proxy at (http:\/\/\S+)/.exec(log())?.[1];
    const proxied = await page.request.get(proxyUrl!);
    const csp = proxied.headers()["content-security-policy"]!;
    expect(proxied.headers()["x-frame-options"]).toBeUndefined();
    expect(csp).toMatch(new RegExp(`script-src 'nonce-${NONCE}' 'strict-dynamic' 'nonce-[A-Za-z0-9+/=]{20,}'`));
    const uiPort = new URL(page.url()).port;
    expect(csp).toContain(`frame-ancestors http://localhost:${uiPort} http://127.0.0.1:${uiPort}`);
    for (const kept of ["default-src 'self'", "object-src 'none'", "base-uri 'none'", "img-src 'self' data:"]) expect(csp).toContain(kept);
  });

  await test.step("an element is selectable", async () => {
    await selectInApp(page, target, "InvoiceTable.tsx");
  });

  await test.step("inspa said once what the proxy changed, and the browser reported no CSP violation", async () => {
    expect(log()).toContain("--keep-headers turns this off");
    expect(log().match(/its page headers were adjusted/g) ?? []).toHaveLength(1);
    expect(log()).toContain("X-Frame-Options removed");
    expect(violations).toEqual([]);
  });
});
