/**
 * The DOM snapshots `scripts/eval/check.mjs`'s `dom` checks read (#1504 part 4, #1528): after a task's run, its copy
 * of the app is served by Vite and each route a check names is rendered in headless Chromium; the page's HTML goes to
 * `<run dir>/dom/<route>.html`.
 *
 * A Vite app (a vite.config) is served by Vite's createServer; an Astro app (an astro.config) by Astro's own dev()
 * (Astro runs Vite inside, with its config: plain Vite can't render .astro pages).
 *
 * Only for the eval, run from the repo: Vite or Astro comes from the app's own install (found from the app folder up)
 * and Chromium from the repo's Playwright. When either is missing, or the app has neither config, the task gets no
 * snapshot and the run says why on stderr; check.mjs then fails its dom checks as "no DOM snapshot".
 */
import { existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Renders `routes` of the app copy at `dir` (made from `appDir`): route to HTML. Throws with why when it can't. */
export type DomRenderer = (dir: string, appDir: string, routes: readonly string[]) => Promise<Record<string, string>>;

const CONFIG_EXTS = ["ts", "mts", "js", "mjs", "cjs"];

/** Which dev server renders the app copy at `dir`: Astro's when it has an astro.config, else Vite's for a vite.config. */
export function devServerFor(dir: string): { kind: "astro" | "vite"; configFile: string } | null {
  for (const kind of ["astro", "vite"] as const) {
    const configFile = CONFIG_EXTS.map((ext) => join(dir, `${kind}.config.${ext}`)).find((f) => existsSync(f));
    if (configFile) return { kind, configFile };
  }
  return null;
}

/** The nearest `node_modules` from `appDir` up that has `pkg` in it: the app's own install, or the repo's hoisted one. */
export function nodeModulesWith(appDir: string, pkg: string): string | null {
  for (let at = resolve(appDir); ; at = dirname(at)) {
    if (existsSync(join(at, "node_modules", pkg, "package.json"))) return join(at, "node_modules");
    if (dirname(at) === at) return null;
  }
}

/** The nearest `node_modules` from `appDir` up that has Vite in it. */
export function nodeModulesWithVite(appDir: string): string | null {
  return nodeModulesWith(appDir, "vite");
}

interface ViteServer {
  listen(): Promise<unknown>;
  close(): Promise<void>;
  httpServer: { address(): AddressInfo | string | null } | null;
}
/** What Astro's programmatic `dev()` resolves to (astro 4 and 5). */
interface AstroDevServer {
  address: AddressInfo;
  stop(): Promise<void>;
}
/** A started dev server: where it listens, and how to stop it. */
interface Started {
  port: number;
  close(): Promise<void>;
}
interface Browser {
  newPage(): Promise<{
    goto(url: string, o: { waitUntil: string; timeout: number }): Promise<{ status(): number } | null>;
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

/** Imports `pkg` as the app copy at `dir` resolves it (through the borrowed `node_modules`). */
async function importFrom<T>(dir: string, pkg: string): Promise<T> {
  return (await import(pathToFileURL(createRequire(join(dir, "package.json")).resolve(pkg)).href)) as T;
}

/**
 * Gives the copy at `dir` the app's install: its own `node_modules` folder holding one link per package of `modules`.
 * Not one link to the whole folder: dev tools write into `node_modules` (Nitro's `.nitro/` dev worker, Vite's `.vite/`
 * cache) and work out paths from there, which a linked folder breaks (and would write into the app's own install).
 */
export function linkInstall(modules: string, dir: string): void {
  const into = join(dir, "node_modules");
  if (existsSync(into)) return;
  mkdirSync(into);
  for (const entry of readdirSync(modules)) if (!entry.startsWith(".") || entry === ".bin") symlinkSync(join(modules, entry), join(into, entry), "dir");
}

async function startVite(dir: string, configFile: string, allow: string[]): Promise<Started> {
  const vite = await importFrom<{ createServer(o: object): Promise<ViteServer> }>(dir, "vite");
  const server = await vite.createServer({
    root: dir,
    configFile,
    logLevel: "silent",
    clearScreen: false,
    // The linked packages resolve to the app's install, outside the copy: let the dev server serve files from it.
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, fs: { allow } },
  });
  const close = () => server.close().catch(() => {});
  try {
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("the dev server has no port");
    return { port: address.port, close };
  } catch (e) {
    await close();
    throw e;
  }
}

async function startAstro(dir: string, allow: string[]): Promise<Started> {
  const astro = await importFrom<{ dev(o: object): Promise<AstroDevServer> }>(dir, "astro");
  // No telemetry from an eval run; Astro reads this when dev() starts.
  process.env["ASTRO_TELEMETRY_DISABLED"] ??= "1";
  const server = await astro.dev({
    root: dir,
    logLevel: "silent",
    devToolbar: { enabled: false },
    server: { host: "127.0.0.1", port: 0 },
    vite: { server: { fs: { allow } } },
  });
  return { port: server.address.port, close: () => server.stop().catch(() => {}) };
}

export const renderRoutes: DomRenderer = async (dir, appDir, routes) => {
  if (!routes.length) return {};
  const found = devServerFor(dir);
  if (!found) throw new Error("not a Vite or Astro app (no vite.config or astro.config): no DOM snapshot");
  const label = found.kind === "astro" ? "Astro" : "Vite";
  const modules = nodeModulesWith(appDir, found.kind);
  if (!modules) throw new Error(`no ${label} installed for ${appDir} (npm install in it first)`);
  // The copy has no install of its own: borrow the app's. Taken after the run's changed files are read, so the
  // links never show as a change; the copy (and the links, not what they point to) is removed after.
  linkInstall(modules, dir);
  const allow = [dir, realpathSync(modules)];
  const server = found.kind === "astro" ? await startAstro(dir, allow) : await startVite(dir, found.configFile, allow);
  let browser: Browser | null = null;
  try {
    browser = await (await chromium()).launch({ headless: true });
    const page = await browser.newPage();
    const dom: Record<string, string> = {};
    for (const route of routes) {
      const res = await page.goto(`http://127.0.0.1:${server.port}${route}`, {
        waitUntil: "networkidle",
        timeout: 30_000,
      });
      // An error page is no snapshot of the app: say so, rather than let check.mjs read it as missing content.
      if (res && res.status() >= 400) throw new Error(`${route} answered ${res.status()}`);
      dom[route] = await page.content();
    }
    return dom;
  } finally {
    await browser?.close().catch(() => {});
    await server.close();
  }
};
