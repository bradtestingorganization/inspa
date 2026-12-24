/**
 * The screenshot browser, "in the box" (#184): handoff screenshots must never need a
 * manual `npx playwright install`.
 *
 * Nothing is launched or downloaded when Inspa starts (#1451): the browser is resolved by the
 * first screenshot that needs one (a step compare, an image export, a handoff, `inspa doctor`),
 * and what was found is reused for the rest of the process.
 *
 * Resolution order:
 *   1. a browser already on the machine: Microsoft Edge (`channel: "msedge"`, always on
 *      Windows 10/11), then Google Chrome (`channel: "chrome"`), then Playwright's own
 *      Chromium if it was already downloaded;
 *   2. otherwise download Playwright's Chromium headless shell, once, with the installer
 *      of the very Playwright version Inspa depends on (one progress line, no bars);
 *   3. if that fails too (offline, proxy), {@link ScreenshotsUnavailableError} with a
 *      plain-words reason: the handoff then completes without screenshots.
 *
 * Every launch / install goes through injectable {@link ScreenshotBrowserDeps}, so the
 * order and the failure paths are unit-tested without a real browser or download.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

/** What a launched browser must offer (a Playwright `Browser` in production). */
export interface LaunchedBrowser {
  close(): Promise<void>;
}

export interface BrowserCandidate {
  /** Shown to the designer, e.g. "Microsoft Edge". */
  label: string;
  /** Playwright channel; undefined = Playwright's bundled Chromium (headless shell). */
  channel?: string;
}

export const BROWSER_CANDIDATES: readonly BrowserCandidate[] = [
  { label: "Microsoft Edge", channel: "msedge" },
  { label: "Google Chrome", channel: "chrome" },
  { label: "Playwright's Chromium" },
];

/**
 * The one progress line shown in the terminal and the UI while downloading. The size is the
 * largest of the measured downloads (#1451, Chrome Headless Shell 153 zip, 2026-11-14):
 * 99 MB macOS arm64, 104 MB macOS x64, 120 MB Linux x64, 120 MB Windows x64.
 */
export const DOWNLOAD_MESSAGE = "Downloading the screenshot browser, one time, up to 120 MB...";

export interface ScreenshotBrowserDeps<B extends LaunchedBrowser = LaunchedBrowser> {
  /** Launch headless with `channel` (undefined = bundled Chromium). Rejects when it can't. */
  launch(channel: string | undefined): Promise<B>;
  /** Download Playwright's Chromium headless shell. Rejects with the reason on failure. */
  install(): Promise<void>;
}

export type BrowserStatus =
  | { state: "unknown" }
  | { state: "checking" }
  | { state: "downloading"; message: string }
  | { state: "ready"; browser: string }
  | { state: "unavailable"; reason: string };

/** How to get a screenshot browser, shown wherever one is missing (`inspa doctor --deep`, image export #471). */
export const SCREENSHOT_BROWSER_FIX =
  "Install Microsoft Edge or Google Chrome, or run `inspa doctor --deep` when online to download the screenshot browser once.";

/** No screenshot browser could be found or downloaded; `message` says why, in plain words. */
export class ScreenshotsUnavailableError extends Error {
  override name = "ScreenshotsUnavailableError";
}

/** First line of an error, without Playwright's ASCII banner boxes. */
export function shortError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.replace(/[╔╗╚╝║═]/g, "").trim())
      .find((l) => l.length > 0) ?? "unknown error";
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}

/**
 * Finds (and if needed downloads) a browser for screenshots. One instance is shared by
 * `inspa doctor` and everything that takes a screenshot, so the download runs once.
 */
export class ScreenshotBrowser<B extends LaunchedBrowser = LaunchedBrowser> {
  private status: BrowserStatus = { state: "unknown" };
  private found: BrowserCandidate | undefined;
  private pending: Promise<BrowserStatus> | undefined;
  private readonly listeners = new Set<(s: BrowserStatus) => void>();
  private onDemand = false;

  constructor(
    private readonly deps: ScreenshotBrowserDeps<B>,
    private readonly candidates: readonly BrowserCandidate[] = BROWSER_CANDIDATES,
  ) {}

  getStatus(): BrowserStatus {
    return this.status;
  }

  /**
   * Let a caller that never waits for a browser (an edit's step shots) resolve it at its first
   * screenshot. The CLI turns this on at startup; it is off otherwise, so unit tests and
   * `INSPA_SKIP_BROWSER_CHECK=1` never launch a browser for an edit.
   */
  enableOnDemand(): void {
    this.onDemand = true;
  }

  /**
   * The status for such a caller, asked right before it takes a screenshot. Nothing is resolved
   * at startup (#1451), so with {@link enableOnDemand} an `unknown` browser reads as `checking`:
   * go ahead, {@link launch} resolves it now. A `downloading` browser still means "skip this one".
   */
  statusOnDemand(): BrowserStatus {
    return this.onDemand && this.status.state === "unknown" ? { state: "checking" } : this.status;
  }

  /** Listen for status changes (e.g. to print the download line). Returns an unsubscribe. */
  onStatus(listener: (s: BrowserStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(s: BrowserStatus): void {
    this.status = s;
    for (const l of this.listeners) l(s);
  }

  /** Try each candidate in order; return the first that launches (still open). */
  private async tryCandidates(): Promise<{ browser: B; candidate: BrowserCandidate } | { errors: string[] }> {
    const errors: string[] = [];
    for (const candidate of this.candidates) {
      try {
        return { browser: await this.deps.launch(candidate.channel), candidate };
      } catch (e) {
        errors.push(`${candidate.label}: ${shortError(e)}`);
      }
    }
    return { errors };
  }

  /**
   * Resolve a browser and return it open (the caller closes it). Concurrent calls share
   * one resolution / download. After a failure the next call tries again (e.g. back online).
   */
  async launch(): Promise<B> {
    if (this.found) {
      try {
        return await this.deps.launch(this.found.channel);
      } catch {
        this.found = undefined; // e.g. Chrome was uninstalled; resolve again.
      }
    }
    while (this.pending) await this.pending.catch(() => undefined);
    // Another caller may have resolved it while we waited (TS can't see that through the await).
    const resolved = this.found as BrowserCandidate | undefined;
    if (resolved) return this.deps.launch(resolved.channel);
    let opened: B | undefined;
    const run = (async (): Promise<BrowserStatus> => {
      this.set({ state: "checking" });
      let r = await this.tryCandidates();
      if (!("browser" in r)) {
        this.set({ state: "downloading", message: DOWNLOAD_MESSAGE });
        try {
          await this.deps.install();
        } catch (e) {
          const s: BrowserStatus = {
            state: "unavailable",
            reason: `no Edge or Chrome was found, and downloading the screenshot browser failed (${shortError(e)})`,
          };
          this.set(s);
          return s;
        }
        r = await this.tryCandidates();
        if (!("browser" in r)) {
          const s: BrowserStatus = {
            state: "unavailable",
            reason: `the screenshot browser was downloaded but would not start (${r.errors.at(-1) ?? "unknown error"})`,
          };
          this.set(s);
          return s;
        }
      }
      this.found = r.candidate;
      opened = r.browser;
      const s: BrowserStatus = { state: "ready", browser: r.candidate.label };
      this.set(s);
      return s;
    })();
    this.pending = run;
    try {
      const s = await run;
      if (s.state !== "ready" || !opened) {
        throw new ScreenshotsUnavailableError(s.state === "unavailable" ? s.reason : "no screenshot browser");
      }
      return opened;
    } finally {
      this.pending = undefined;
    }
  }

  /** Resolve (downloading if needed) and close again: for `inspa doctor`. Never throws. */
  async prepare(): Promise<BrowserStatus> {
    try {
      const b = await this.launch();
      await b.close().catch(() => undefined);
    } catch {
      /* status says why */
    }
    return this.status;
  }
}

/** Playwright's own CLI (`playwright-core/cli.js`) for the Playwright version Inspa depends on. */
export function playwrightCliPath(): string {
  const pkg = createRequire(import.meta.url).resolve("playwright-core/package.json");
  return path.join(path.dirname(pkg), "cli.js");
}

/** Real deps: Playwright `chromium.launch`, and `playwright install --only-shell chromium`. */
export function playwrightBrowserDeps(): ScreenshotBrowserDeps<import("playwright-core").Browser> {
  return {
    async launch(channel) {
      const { chromium } = await import("playwright-core");
      return chromium.launch(channel ? { channel, headless: true } : { headless: true });
    },
    install() {
      return new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, [playwrightCliPath(), "install", "--only-shell", "--no-progress", "chromium"], {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        let output = "";
        child.stdout.on("data", (d: Buffer) => (output += d.toString()));
        child.stderr.on("data", (d: Buffer) => (output += d.toString()));
        child.on("error", reject);
        child.on("exit", (code) => {
          if (code === 0) resolve();
          else {
            const lines = output
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean);
            const err = lines.find((l) => /error|fail/i.test(l)) ?? lines.at(-1) ?? `exit code ${code}`;
            reject(new Error(err));
          }
        });
      });
    },
  };
}

let shared: ScreenshotBrowser<import("playwright-core").Browser> | undefined;

/** The process-wide screenshot browser used by the default handoff screenshotter. */
export function sharedScreenshotBrowser(): ScreenshotBrowser<import("playwright-core").Browser> {
  return (shared ??= new ScreenshotBrowser(playwrightBrowserDeps()));
}
