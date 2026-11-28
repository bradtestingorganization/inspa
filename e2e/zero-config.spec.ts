// Playwright project `zero-config` (derived from this file, see e2e/projects.mjs): the spec starts its own
// `inspa` on a temp copy of the demo whose vite.config has the Inspa plugin taken out.
//
// E2E for #1424: with no Inspa plugin in the project's config, `inspa` opens the app through the
// local proxy (packages/cli/src/app-proxy.ts) by default:
// - it says so, and the "Your app" frame loads from the proxy's URL, not the dev server's;
// - the overlay is in the page (put there by the proxy: the page does not load the plugin's client),
//   and it installed its layer;
// - a source edit hot-reloads the app inside Inspa with no page load;
// - stopping `inspa` closes the proxy.
// Not checked here: hovering and selecting an element. The overlay only answers on elements whose
// source it knows; without the plugin that comes from the runtime source lookup, which #1420 wires
// into the overlay.
//
// Runs against a throwaway copy of examples/invoices (examples/.e2e-zero-config-<random>/, gitignored).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, isUp, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let log: () => string = () => "";

/**
 * The demo's vite.config without the Inspa plugin: its import line, and its call in `plugins`
 * (found by name and matched to its closing parenthesis, so the test follows edits to the config).
 */
function withoutPlugin(source: string): string {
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
  return out;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-zero-config-");
  const config = join(tmp, "vite.config.ts");
  const stripped = withoutPlugin(readFileSync(config, "utf8"));
  expect(stripped).not.toContain("inspa");
  writeFileSync(config, stripped);
  git(tmp, "commit", "-q", "-am", "no Inspa plugin", "--no-gpg-sign");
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

test("a project without the plugin opens through the proxy: overlay in the page, hot reload, proxy closed on stop", async ({ page }) => {
  test.setTimeout(180_000);
  const devUrl = /Dev server running at (http:\/\/\S+)/.exec(log())?.[1];
  const proxyUrl = /through the Inspa proxy at (http:\/\/\S+)/.exec(log())?.[1];
  expect(devUrl, log()).toBeTruthy();
  expect(proxyUrl, log()).toBeTruthy();
  expect(new URL(proxyUrl!).host).not.toBe(new URL(devUrl!).host);

  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const original = readFileSync(file, "utf8");
  const heading = />([^<>{}]+)<\/th>/.exec(original)?.[1];
  expect(heading, "a column heading with plain text in InvoiceTable.tsx").toBeTruthy();

  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));

  await page.goto(inspaUrl);
  const frame = page.locator('iframe[title="Your app"]');
  const app = page.frameLocator('iframe[title="Your app"]');
  const target = app.getByRole("columnheader", { name: heading!, exact: true });
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));

  await test.step("the app frame loads from the proxy, and the proxy put the overlay in the page", async () => {
    expect(new URL((await frame.getAttribute("src"))!).host).toBe(new URL(proxyUrl!).host);
    const inPage = await app.locator("html").evaluate(() => ({
      host: location.host,
      meta: (window as unknown as { __INSPA__?: { root?: string; runtimeSource?: boolean } }).__INSPA__,
      pluginClient: !!document.querySelector('script[src^="/@inspa/client"]'),
      proxyClients: document.querySelectorAll('script[src^="/__inspa/client.js"]').length,
    }));
    expect(inPage.host).toBe(new URL(proxyUrl!).host);
    expect(inPage.pluginClient).toBe(false);
    expect(inPage.proxyClients).toBe(1);
    expect(inPage.meta?.runtimeSource).toBe(true);
    expect(inPage.meta?.root).toBe(tmp.replace(/\\/g, "/"));
    // The overlay installed itself: its layer is in the page. (Its hover outline only shows on an
    // element with a known source, which a plugin-free page gets from #1420.)
    await expect(app.locator('[data-inspa-overlay="hover"]')).toBeAttached({ timeout: 15_000 });
    // Hot reload's socket goes to the proxy, not around it.
    const devPort = new URL(devUrl!).port;
    expect(sockets.filter((u) => new URL(u).port === devPort)).toEqual([]);
    expect(sockets.some((u) => new URL(u).host === new URL(proxyUrl!).host)).toBe(true);
  });

  await test.step("a source edit hot-reloads the app with no page load", async () => {
    await app.locator("html").evaluate(() => ((window as unknown as { __e2eNoReload?: boolean }).__e2eNoReload = true));
    writeFileSync(file, original.replace(`>${heading}</th>`, ">Client (hot)</th>"));
    await expect(app.getByRole("columnheader", { name: "Client (hot)", exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await app.locator("html").evaluate(() => (window as unknown as { __e2eNoReload?: boolean }).__e2eNoReload)).toBe(true);
  });

  await test.step("stopping Inspa closes the proxy", async () => {
    expect(await isUp(proxyUrl!)).toBe(true);
    await killTree(inspa!);
    expect(await isUp(proxyUrl!)).toBe(false);
    expect(await isUp(devUrl!)).toBe(false);
  });
});
