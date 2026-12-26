/**
 * How `inspa` opens the customer's app (#1424, zero-config install): directly, as before, or
 * through the local proxy (./proxy/index.ts) that puts the Inspa overlay into the page.
 *
 * ## The rule (`chooseAppProxy`)
 * 1. `--no-proxy`: direct. `--proxy`: through the proxy. A flag always wins.
 * 2. No flag, and the project's `vite.config.*` imports `@inspa/vite-plugin` (or its
 *    `next.config.*` imports `@inspa/next`): direct. The build plugin already puts the overlay
 *    in the page, so such a project runs exactly as it did before the proxy existed.
 * 3. No flag and no plugin: through the proxy. This is the "no config edit" default.
 * 4. No flag, but the proxy cannot serve this app (an `https:` dev server, or a CLI without its
 *    built overlay modules): direct, with one line saying why. With `--proxy` that is an error.
 *
 * The check in 2 reads the config source with comments removed; it does not run it. If it is ever
 * wrong in the "proxy" direction nothing breaks: the proxy leaves a page that already loads the
 * plugin's client alone, so there is one overlay, never two.
 *
 * ## What is proxied (`openApp`)
 * The choice is made once per run, for the project folder, and holds for every dev server of that
 * run: the app itself, and the servers started for options, compare-with-main, base previews and
 * component previews (`startDevServer`, handed to the variants API). Each gets its own proxy in
 * front of its own URL, with its own worktree as the overlay's `root`, and callers only ever see
 * the proxy's URL. Stopping a server closes its proxy; `close()` closes whatever is left.
 *
 * ## Fixtures (#242, ./proxy/fixtures.ts)
 * The app's own proxy always has a fixtures store on `inspa/fixtures/<name>.json` (`--fixtures-name`, default
 * `default`), in the mode `--fixtures` gave (default `off`: recording is opt-in). `OpenedApp.fixtures` is that store,
 * for the fixtures routes (./fixtures-api.ts) to switch while Inspa runs; null when the app is opened directly.
 * The option and preview dev servers' proxies never record or replay.
 *
 * One more server shares that store (#851): the clone's own dev server, started beside a deployed preview
 * (`startLocalDevServer`, for ./attach/local-frame.ts). Its proxy answers from the same file in the same mode, records
 * into it, and follows every mode or file switch, so the local server's API calls go through the fixtures exactly as the
 * preview's do (a backend behind a VPN or sign-in still answers from them).
 *
 * ## A staging CA (`--ca <file>`, #851)
 * A preview or staging URL signed by a company CA: `readCaFile` reads and checks the certificate, and every proxy of
 * the run trusts it besides the system's CAs (only proxies in front of an `https:` target use it). It replaces
 * `NODE_EXTRA_CA_CERTS` for those proxies, so a run that needs both names the one CA here.
 */
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DevServerStarter } from "@inspa/core";
import { findNextConfig, findViteConfig, frameworkDevServer } from "./devserver.js";
import type { FixtureMode } from "@inspa/core";
import {
  type AppSignalListener,
  createFixtureStore,
  defaultOverlayDir,
  type FixtureControl,
  type FixtureStore,
  fixturesFilePath,
  OVERLAY_BUNDLE_FILE,
  startProxy,
  type ProxyHandle,
} from "./proxy/index.js";
import { isNextProject, noteRuntimeSession } from "@inspa/core";
import { HOME_URL_ENV, launcherUrlOf } from "./launcher/reach.js";
import { isStaticProject } from "./static/project.js";
import { startStaticServer } from "./static/server.js";

/** Options, compare-with-main and base previews of an HTML/CSS project: its own static server per worktree. */
export const staticDevServer =
  (): DevServerStarter =>
  async ({ cwd }) => {
    const served = await startStaticServer({ root: cwd });
    return { url: served.url, stop: served.close };
  };

/** The packages whose import in the project's config means "the overlay is already in the page". */
const PLUGIN_PACKAGES = /["'`]@inspa\/(?:vite-plugin|next)["'`]/;

/** `source` without block and line comments (string contents are kept; the `//` of a URL is not a comment). */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** Whether the project in `cwd` already has the Inspa build plugin in its Vite or Next config. */
export function pluginConfigured(cwd: string): boolean {
  const config = findViteConfig(cwd) ?? findNextConfig(cwd);
  if (!config) return false;
  try {
    return PLUGIN_PACKAGES.test(stripComments(readFileSync(config, "utf8")));
  } catch {
    return false;
  }
}

/**
 * Whether the app serves the component harness page (`/__inspa/component`, #1887): the Library's previews, component
 * stills and component nodes all load it. Only `@inspa/vite-plugin` serves it, and only when the app is opened directly:
 * the proxy answers every `/__inspa/` URL itself (./proxy/index.ts), so behind it that page is a 404. A Next app has no
 * harness yet (#1219), and neither has an HTML/CSS project or a Vite app with no plugin.
 */
export function servesComponentHarness(cwd: string, proxied: boolean): boolean {
  if (proxied || isNextProject(cwd) || !findViteConfig(cwd)) return false;
  return pluginConfigured(cwd);
}

/**
 * Whether the daemon clears a crash when its file changes (FR-8, ./frame-status.ts `filesChanged`). Only when the app
 * is opened directly with a build plugin whose overlay forgets its errors on a hot update, so a page that still throws
 * posts again: a Vite config (the plugin fires `inspa:hot-update` on `vite:afterUpdate`), or a Next config that loads
 * `@inspa/next` (its overlay fires it on each Fast Refresh, packages/next/src/fast-refresh.ts, #950). Behind the proxy
 * the daemon hears the dev server's own socket instead; with neither, nothing would post the crash again.
 */
export function clearsCrashOnFileChange(cwd: string, proxied: boolean): boolean {
  if (proxied) return false;
  if (findViteConfig(cwd)) return true;
  return Boolean(findNextConfig(cwd)) && pluginConfigured(cwd);
}

export interface AppProxyChoice {
  proxy: boolean;
  /** Why: a flag decided, the plugin was found, or the default applied. */
  because: "flag" | "plugin" | "default";
}

/** Rules 1 to 3 above. `flag` is `--proxy` (true), `--no-proxy` (false) or undefined. */
export function chooseAppProxy(cwd: string, flag: boolean | undefined, devUrl?: string): AppProxyChoice {
  if (flag !== undefined) return { proxy: flag, because: "flag" };
  // #851: a deployed preview has no plugin of ours in it, so the proxy is the only way the overlay gets in.
  if (devUrl && /^https:/i.test(devUrl)) return { proxy: true, because: "default" };
  return pluginConfigured(cwd) ? { proxy: false, because: "plugin" } : { proxy: true, because: "default" };
}

export interface CaFile {
  /** PEM text to trust: the file's own (a bundle of several certificates stays whole), or a DER file turned to PEM. */
  pem: string;
  /** The first certificate's subject, for the line that says which CA is trusted. */
  subject: string;
}

/** Read `--ca <file>` (an absolute path). Throws an Error that says what is wrong with the file, never a stack. */
export function readCaFile(file: string): CaFile {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const why = code === "ENOENT" ? "no such file" : code === "EISDIR" ? "it is a folder" : (e as Error).message;
    throw new Error(`Can't read the --ca file ${file}: ${why}`, { cause: e });
  }
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(bytes);
  } catch (e) {
    throw new Error(
      `The --ca file ${file} is not a certificate. Pass the CA's certificate (the .pem or .crt file your IT team gives out), not a key or a page.`,
      {
        cause: e,
      },
    );
  }
  const text = bytes.toString("utf8");
  return { pem: text.includes("-----BEGIN ") ? text : cert.toString(), subject: cert.subject.replace(/\n/g, ", ") };
}

/** Why the proxy cannot be put in front of `devUrl`, or undefined when it can (rule 4). */
export function proxyObstacle(devUrl: string, overlayDir: string = defaultOverlayDir()): string | undefined {
  let protocol: string;
  try {
    protocol = new URL(devUrl).protocol;
  } catch {
    return `"${devUrl}" is not a URL`;
  }
  if (protocol !== "http:" && protocol !== "https:") return `the proxy only supports http: and https: URLs (got ${devUrl})`;
  for (const file of ["client.js", OVERLAY_BUNDLE_FILE]) {
    if (!existsSync(join(overlayDir, file))) return `the overlay modules are not built (no ${join(overlayDir, file)})`;
  }
  return undefined;
}

export interface OpenAppOptions {
  /** The project folder. */
  cwd: string;
  /** URL of the app's dev server (started by Inspa or attached with `--url`). */
  devUrl: string;
  /** `--proxy` / `--no-proxy`; undefined picks by the rule above. */
  proxy?: boolean | undefined;
  out: (text: string) => void;
  /** The starter to put proxies in front of (default: `frameworkDevServer()`). Tests inject one. */
  startDevServer?: DevServerStarter;
  /** Directory of the built overlay modules (default: the CLI's own). Tests inject one. */
  overlayDir?: string;
  /** `--keep-headers` (#1448): the proxy passes the app's X-Frame-Options and CSP through unchanged. */
  keepHeaders?: boolean | undefined;
  /**
   * Frame status (FR-8, ./frame-status.ts): what the proxy in front of the app sees of it. Only the app's own proxy
   * reports; the option and Compare with main dev servers' proxies do not, so stopping one never touches the frames.
   */
  onAppSignal?: AppSignalListener;
  /** `--fixtures <mode>` and `--fixtures-name <name>` (#242): how the app's proxy uses `inspa/fixtures/<name>.json`. */
  fixtures?: { mode?: FixtureMode | undefined; name?: string | undefined } | undefined;
  /** `--ca <file>` (#851), already read: a CA the proxies trust for an `https:` target, besides the system's. */
  ca?: string | undefined;
}

export interface OpenedApp {
  /** The URL to load the app from: the proxy's, or `devUrl` itself when not proxied. */
  url: string;
  proxied: boolean;
  /** Set when proxied: starts a dev server with a proxy in front of it and returns the proxy's URL. */
  startDevServer?: DevServerStarter;
  /**
   * Set when proxied: `startDevServer` for the project folder's own dev server beside a deployed preview (#851,
   * ./attach/local-frame.ts). Its proxy shares the app proxy's fixtures store: same file, same mode, same switches.
   */
  startLocalDevServer?: DevServerStarter;
  /** Close every proxy still open. Safe to call more than once. */
  close: () => Promise<void>;
  /**
   * Tell the proxies the Inspa UI's port once its server is up (#1448): the app's pages may then be
   * framed by that exact origin only. Until then they may be framed by any page on this machine.
   */
  frameUi: (port: number) => void;
  /** The app proxy's fixtures store (#242): its file, mode and fixtures. Null when the app is opened directly. */
  fixtures: FixtureControl | null;
}

/** Decide how the app is opened and, when it goes through the proxy, start that proxy. */
export async function openApp(options: OpenAppOptions): Promise<OpenedApp> {
  const { cwd, devUrl, out } = options;
  const choice = chooseAppProxy(cwd, options.proxy, devUrl);
  const direct: OpenedApp = { url: devUrl, proxied: false, close: async () => undefined, frameUi: () => undefined, fixtures: null };
  if (!choice.proxy) return direct;

  const overlayDir = options.overlayDir ?? defaultOverlayDir();
  const obstacle = proxyObstacle(devUrl, overlayDir);
  if (obstacle) {
    if (choice.because === "flag") throw new Error(`--proxy can't be used here: ${obstacle}.`);
    out(`Opening your app directly, without the Inspa proxy: ${obstacle}.\n`);
    return direct;
  }

  // Framing headers (#1448): one line the first time the proxy changes a page's headers, naming what it changed.
  let told = false;
  const onHeadersAdjusted = (changes: string[]): void => {
    if (told) return;
    told = true;
    out(`Inspa proxy: so the canvas can show your app, its page headers were adjusted in dev only (${changes.join("; ")}); --keep-headers turns this off\n`);
  };
  // Webpack runtime edits (#1614): one line the first time a page's Subresource Integrity turns them off.
  let toldEdits = false;
  const onRuntimeEditsOff = (why: string): void => {
    if (toldEdits) return;
    toldEdits = true;
    out(`Inspa proxy: elements of this webpack app can't be selected without the plugin: ${why}. The page itself is served unchanged.\n`);
  };
  let uiPort: number | undefined;
  const open = new Set<ProxyHandle>();
  /** Per proxy: takes back what `noteRuntimeSession` said about its root. */
  const sessions = new Map<ProxyHandle, () => void>();
  // Only the app's own proxy, and the clone's own dev server beside a deployed preview (#851), get the fixtures store:
  // one store, so a mode or file switch reaches both.
  const fixtures = { file: fixturesFilePath(cwd, options.fixtures?.name ?? "default"), mode: options.fixtures?.mode ?? "off" };
  const store = createFixtureStore(fixtures, (line) => console.error(line));
  const front = async (target: string, root: string, onAppSignal?: AppSignalListener, fixtureStore?: FixtureStore): Promise<ProxyHandle> => {
    const proxy = await startProxy({
      target,
      root,
      overlayDir,
      keepHeaders: options.keepHeaders,
      onHeadersAdjusted,
      onRuntimeEditsOff,
      uiPort: () => uiPort,
      homePort: Number(new URL(launcherUrlOf(process.env[HOME_URL_ENV]) ?? "http://x").port) || undefined,
      ...(options.ca ? { ca: options.ca } : {}),
      ...(onAppSignal ? { onAppSignal } : {}),
      ...(fixtureStore ? { fixtureStore } : {}),
    });
    open.add(proxy);
    // No plugin in this project's config: the page's source locations are read at run time, and the
    // edit routes then take no location on trust (./source-rev.ts, #1422).
    // An HTML/CSS project's static server stamps each element from the file as it is on disk, as the plugin does.
    if (!pluginConfigured(root) && !isStaticProject(root)) sessions.set(proxy, noteRuntimeSession(root));
    return proxy;
  };
  const shut = (proxy: ProxyHandle): Promise<void> => {
    sessions.get(proxy)?.();
    sessions.delete(proxy);
    return open.delete(proxy) ? proxy.close() : Promise.resolve();
  };

  const main = await front(devUrl, cwd, options.onAppSignal, store);
  // The path and query of the dev server's URL (`--url http://localhost:5173/app`) stay as given.
  const given = new URL(devUrl);
  const url = `${main.url}${given.pathname}${given.search}`;
  out(
    choice.because === "flag"
      ? `Opening it through the Inspa proxy at ${main.url} (--proxy)\n`
      : `Opening it through the Inspa proxy at ${main.url} (no Inspa plugin in this project's config; --no-proxy opens it directly)\n`,
  );
  if (fixtures.mode !== "off") {
    const what = {
      record: "recording your app's API answers into",
      replay: "answering your app's API from",
      fallback: "answering your app's API, when it is down, from",
    };
    out(`Fixtures (--fixtures ${fixtures.mode}): ${what[fixtures.mode]} ${fixtures.file}\n`);
  }
  if (main.adjustsHeaders) {
    out(
      "The proxy lets the canvas frame your app: on its pages it removes X-Frame-Options, limits CSP frame-ancestors to this machine and allows only the Inspa script in script-src (--keep-headers turns this off)\n",
    );
  }

  const inner = options.startDevServer ?? (isStaticProject(cwd) ? staticDevServer() : frameworkDevServer());
  const starter =
    (fixtureStore?: FixtureStore): DevServerStarter =>
    async (opts) => {
      const server = await inner(opts);
      let proxy: ProxyHandle;
      try {
        proxy = await front(server.url, opts.cwd, undefined, fixtureStore);
      } catch (e) {
        await server.stop();
        throw e;
      }
      return { url: proxy.url, stop: () => Promise.all([shut(proxy), server.stop()]).then(() => undefined) };
    };

  return {
    url,
    proxied: true,
    startDevServer: starter(),
    startLocalDevServer: starter(store),
    close: () => Promise.all([...open].map(shut)).then(() => undefined),
    frameUi: (port) => {
      uiPort = port;
    },
    fixtures: main.fixtures,
  };
}
