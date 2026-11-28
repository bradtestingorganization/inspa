import { describe, expect, it } from "vitest";
import {
  BROWSER_CANDIDATES,
  DOWNLOAD_MESSAGE,
  ScreenshotBrowser,
  ScreenshotsUnavailableError,
  shortError,
  type BrowserStatus,
} from "./screenshot-browser.js";

interface Fake {
  channel: string | undefined;
  closed: boolean;
  close(): Promise<void>;
}

/** Launch stub: `available` lists which channels launch (undefined = bundled Chromium). */
function deps(opts: { available: Array<string | undefined>; afterInstall?: Array<string | undefined>; installError?: string }) {
  let available = [...opts.available];
  const launches: Array<string | undefined> = [];
  let installs = 0;
  return {
    launches,
    get installs() {
      return installs;
    },
    deps: {
      async launch(channel: string | undefined): Promise<Fake> {
        launches.push(channel);
        if (!available.includes(channel)) {
          throw new Error(
            `browserType.launch: Executable doesn't exist at /x/${channel ?? "chrome-headless-shell"}\n╔════╗\n║ npx playwright install ║\n╚════╝`,
          );
        }
        const b: Fake = { channel, closed: false, close: async () => void (b.closed = true) };
        return b;
      },
      async install() {
        installs++;
        if (opts.installError) throw new Error(opts.installError);
        available = [...available, ...(opts.afterInstall ?? [undefined])];
      },
    },
  };
}

describe("ScreenshotBrowser resolution order (#184)", () => {
  it("tries Edge, then Chrome, then Playwright's Chromium", () => {
    expect(BROWSER_CANDIDATES.map((c) => c.channel)).toEqual(["msedge", "chrome", undefined]);
  });

  it("uses Edge when it launches, without trying anything else", async () => {
    const d = deps({ available: ["msedge", "chrome", undefined] });
    const sb = new ScreenshotBrowser(d.deps);
    const b = await sb.launch();
    expect(b.channel).toBe("msedge");
    expect(d.launches).toEqual(["msedge"]);
    expect(sb.getStatus()).toEqual({ state: "ready", browser: "Microsoft Edge" });
  });

  it("falls back to Chrome, then the bundled Chromium, when earlier launches fail", async () => {
    const chrome = deps({ available: ["chrome"] });
    expect((await new ScreenshotBrowser(chrome.deps).launch()).channel).toBe("chrome");
    expect(chrome.launches).toEqual(["msedge", "chrome"]);

    const bundled = deps({ available: [undefined] });
    const sb = new ScreenshotBrowser(bundled.deps);
    expect((await sb.launch()).channel).toBeUndefined();
    expect(bundled.launches).toEqual(["msedge", "chrome", undefined]);
    expect(bundled.installs).toBe(0);
    // Remembered: the next launch goes straight to the browser that worked.
    await sb.launch();
    expect(bundled.launches).toEqual(["msedge", "chrome", undefined, undefined]);
  });

  it("downloads the headless shell once when nothing launches, with one progress status", async () => {
    const d = deps({ available: [] });
    const sb = new ScreenshotBrowser(d.deps);
    const seen: BrowserStatus[] = [];
    sb.onStatus((s) => seen.push(s));
    const b = await sb.launch();
    expect(b.channel).toBeUndefined();
    expect(d.installs).toBe(1);
    expect(seen.map((s) => s.state)).toEqual(["checking", "downloading", "ready"]);
    expect(seen[1]).toEqual({ state: "downloading", message: DOWNLOAD_MESSAGE });
    // The measured size (#1451): the largest platform's zip, not a guess.
    expect(DOWNLOAD_MESSAGE).toBe("Downloading the screenshot browser, one time, up to 120 MB...");
  });

  it("does nothing until something asks for a browser (#1451)", () => {
    const d = deps({ available: ["msedge"] });
    const sb = new ScreenshotBrowser(d.deps);
    sb.onStatus(() => undefined);
    sb.enableOnDemand();
    expect(sb.getStatus()).toEqual({ state: "unknown" });
    expect(sb.statusOnDemand()).toEqual({ state: "checking" });
    expect(d.launches).toEqual([]);
    expect(d.installs).toBe(0);
  });

  it("statusOnDemand tells a step shot to go ahead only once on-demand is enabled, and never during a download", async () => {
    const off = new ScreenshotBrowser(deps({ available: [] }).deps);
    expect(off.statusOnDemand()).toEqual({ state: "unknown" });

    let release = () => {};
    const d = deps({ available: [] });
    const sb = new ScreenshotBrowser({
      ...d.deps,
      install: async () => {
        await new Promise<void>((r) => (release = r));
        await d.deps.install();
      },
    });
    sb.enableOnDemand();
    expect(sb.statusOnDemand()).toEqual({ state: "checking" });
    const first = sb.launch(); // the first screenshot resolves it: nothing installed, so one download
    await expect.poll(() => sb.getStatus().state).toBe("downloading");
    expect(sb.statusOnDemand()).toEqual({ state: "downloading", message: DOWNLOAD_MESSAGE });
    release();
    expect((await first).channel).toBeUndefined();
    expect(sb.statusOnDemand()).toEqual({ state: "ready", browser: "Playwright's Chromium" });
    // Reused: the next screenshot launches what was found, with no second download.
    await sb.launch();
    expect(d.installs).toBe(1);
    expect(d.launches.at(-1)).toBeUndefined();
  });

  it("shares one resolution between concurrent callers (doctor + handoff)", async () => {
    const d = deps({ available: [] });
    const sb = new ScreenshotBrowser(d.deps);
    const [a, b] = await Promise.all([sb.prepare(), sb.launch()]);
    expect(a).toEqual({ state: "ready", browser: "Playwright's Chromium" });
    expect(b.channel).toBeUndefined();
    expect(d.installs).toBe(1);
  });

  it("reports a plain-words reason, with no Playwright banner, when the download fails", async () => {
    const d = deps({ available: [], installError: "getaddrinfo ENOTFOUND cdn.playwright.dev" });
    const sb = new ScreenshotBrowser(d.deps);
    const err = await sb.launch().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScreenshotsUnavailableError);
    const msg = (err as Error).message;
    expect(msg).toContain("downloading the screenshot browser failed");
    expect(msg).toContain("ENOTFOUND");
    expect(msg).not.toMatch(/╔|npx playwright install/);
    expect(sb.getStatus().state).toBe("unavailable");
    // prepare() never throws, and a later call tries again (e.g. back online).
    expect((await sb.prepare()).state).toBe("unavailable");
    expect(d.installs).toBe(2);
  });

  it("prepare() closes the browser it opened", async () => {
    const d = deps({ available: ["chrome"] });
    let opened: Fake | undefined;
    const sb = new ScreenshotBrowser({
      ...d.deps,
      launch: async (c) => (opened = await d.deps.launch(c)),
    });
    expect(await sb.prepare()).toEqual({ state: "ready", browser: "Google Chrome" });
    expect(opened?.closed).toBe(true);
  });
});

describe("shortError", () => {
  it("keeps the first meaningful line and drops banner boxes", () => {
    expect(shortError(new Error("╔══╗\n║ Looks like Playwright ║\n╚══╝"))).toBe("Looks like Playwright");
    expect(shortError("x".repeat(300))).toHaveLength(200);
  });
});
