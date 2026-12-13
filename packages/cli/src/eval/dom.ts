/**
 * The DOM snapshots `scripts/eval/check.mjs`'s `dom` checks read (#1504 part 4, #1528): after a task's run, its copy
 * of the app is served by Vite and each route a check names is rendered in headless Chromium; the page's HTML goes to
 * `<run dir>/dom/<route>.html`.
 *
 * Only for the eval, run from the repo: Vite comes from the app's own install (found from the app folder up) and
 * Chromium from the repo's Playwright. When either is missing, or the app has no Vite config, the task gets no
 * snapshot and the run says why on stderr; check.mjs then fails its dom checks as "no DOM snapshot".
 */
import { existsSync, symlinkSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Renders `routes` of the app copy at `dir` (made from `appDir`): route to HTML. Throws with why when it can't. */
export type DomRenderer = (dir: string, appDir: string, routes: readonly string[]) => Promise<Record<string, string>>;

const VITE_CONFIGS = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs"];

/** The nearest `node_modules` from `appDir` up that has Vite in it: the app's own install, or the repo's hoisted one. */
export function nodeModulesWithVite(appDir: string): string | null {
  for (let at = resolve(appDir); ; at = dirname(at)) {
    if (existsSync(join(at, "node_modules", "vite", "package.json"))) return join(at, "node_modules");
    if (dirname(at) === at) return null;
  }
}

interface ViteServer {
  listen(): Promise<unknown>;
  close(): Promise<void>;
  httpServer: { address(): AddressInfo | string | null } | null;
}
interface Browser {
  newPage(): Promise<{
    goto(url: string, o: { waitUntil: string; timeout: number }): Promise<unknown>;
    content(): Promise<string>;
  }>;
  close(): Promise<void>;
}

/** Loads Playwright's Chromium from wherever this CLI runs in the repo (a dev dependency of the repo, not the CLI). */
async function chromium(): Promise<{
  launch(o: { headless: boolean }): Promise<Browser>;
}> {
  for (const spec of ["playwright", "@playwright/test"]) {
    try {
      const mod = (await import(spec)) as {
        chromium?: { launch(o: { headless: boolean }): Promise<Browser> };
      };
      if (mod.chromium) return mod.chromium;
    } catch {
      /* try the next */
    }
  }
  throw new Error("no Playwright to render with (npm ci at the repo root, then npx playwright install chromium)");
}

export const renderRoutes: DomRenderer = async (dir, appDir, routes) => {
  if (!routes.length) return {};
  const configFile = VITE_CONFIGS.map((f) => join(dir, f)).find((f) => existsSync(f));
  if (!configFile) throw new Error("not a Vite app (no vite.config): no DOM snapshot");
  const modules = nodeModulesWithVite(appDir);
  if (!modules) throw new Error(`no Vite installed for ${appDir} (npm install in it first)`);
  // The copy has no install of its own: borrow the app's. Taken after the run's changed files are read, so the
  // link never shows as a change; the copy (and the link, not what it points to) is removed after.
  if (!existsSync(join(dir, "node_modules"))) symlinkSync(modules, join(dir, "node_modules"), "dir");
  const vite = (await import(pathToFileURL(createRequire(join(dir, "package.json")).resolve("vite")).href)) as {
    createServer(o: object): Promise<ViteServer>;
  };
  const server = await vite.createServer({
    root: dir,
    configFile,
    logLevel: "silent",
    clearScreen: false,
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  });
  let browser: Browser | null = null;
  try {
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("the dev server has no port");
    browser = await (await chromium()).launch({ headless: true });
    const page = await browser.newPage();
    const dom: Record<string, string> = {};
    for (const route of routes) {
      await page.goto(`http://127.0.0.1:${address.port}${route}`, {
        waitUntil: "networkidle",
        timeout: 30_000,
      });
      dom[route] = await page.content();
    }
    return dom;
  } finally {
    await browser?.close().catch(() => {});
    await server.close().catch(() => {});
  }
};
