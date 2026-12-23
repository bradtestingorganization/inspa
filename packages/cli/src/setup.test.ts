import { describe, expect, it } from "vitest";
import { DOWNLOAD_MESSAGE, type BrowserStatus } from "@inspa/core";
import { startSetup, type BrowserProbe } from "./setup.js";

const noFiles = { readFile: () => undefined, homeDir: "/home/d" };

/** A screenshot browser that does nothing until the test says a screenshot resolved it (`use`). */
function probe(): BrowserProbe & { onDemand: boolean; listeners: number; use(...steps: BrowserStatus[]): void } {
  let status: BrowserStatus = { state: "unknown" };
  const listeners = new Set<(s: BrowserStatus) => void>();
  const p = {
    onDemand: false,
    get listeners() {
      return listeners.size;
    },
    getStatus: () => status,
    onStatus(l: (s: BrowserStatus) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    enableOnDemand() {
      p.onDemand = true;
    },
    use(...steps: BrowserStatus[]) {
      for (const s of steps) {
        status = s;
        for (const l of listeners) l(s);
      }
    },
  };
  return p;
}

describe("startSetup (#184)", () => {
  it("prints nothing about sign-in at startup, and serves it to the UI (#1453)", async () => {
    let out = "";
    const none = { findDeps: { env: {}, platform: "linux", homeDir: "/home/d", isFile: () => false, readDir: () => [] }, bundled: () => undefined };
    const s = startSetup({ deps: { env: { INSPA_AGENT: "claude" }, ...noFiles }, ...none, browser: false, out: (t) => (out += t) });
    expect(await s.info()).toMatchObject({
      agent: "claude",
      signIn: { signedIn: false, fix: expect.stringContaining("claude") },
      install: { state: "not-installed" },
    });
    const fake = startSetup({ deps: { env: { INSPA_AGENT: "fake" }, ...noFiles }, browser: false, out: (t) => (out += t) });
    expect(await fake.info()).toMatchObject({ agent: "fake", signIn: null });
    expect(out).toBe("");
  });

  it("names the cloud provider the agent runs through, and a misconfigured one gets its own fix (#241)", async () => {
    const files: Record<string, string> = {};
    const readFile = (p: string): string | undefined => files[p.replace(/\\/g, "/")];
    const deps = { env: { INSPA_CONFIG_DIR: "/cfg", INSPA_AGENT: "claude" }, readFile, homeDir: "/home/d", platform: "linux" };
    files["/cfg/settings.json"] = JSON.stringify({ agentProvider: { kind: "bedrock", region: "eu-west-1" } });
    const start = () => startSetup({ deps, bundled: () => "/never/run", browser: false, out: () => {} });
    expect((await start().info()).signIn).toEqual({ signedIn: true, message: "Signed in through Amazon Bedrock (eu-west-1)" });
    files["/cfg/settings.json"] = JSON.stringify({ agentProvider: { kind: "vertex", region: "us-east5" } });
    expect((await start().info()).signIn).toMatchObject({ signedIn: false, message: expect.stringMatching(/"projectId".*Google Cloud project id/s) });
  });

  it("does no browser work at startup: the browser is unknown until a screenshot resolves it (#1451)", async () => {
    let out = "";
    const p = probe();
    const s = startSetup({ deps: { env: { INSPA_AGENT: "fake" }, ...noFiles }, browser: p, out: (t) => (out += t) });
    expect((await s.info()).browser).toEqual({ state: "unknown" });
    expect(out).toBe("");
    // Step shots may resolve it at their first screenshot.
    expect(p.onDemand).toBe(true);
    s.close();
  });

  it("prints the one download line when the first screenshot has to download the browser", async () => {
    let out = "";
    const p = probe();
    const s = startSetup({ deps: { env: { INSPA_AGENT: "fake" }, ...noFiles }, browser: p, out: (t) => (out += t) });
    p.use({ state: "checking" }, { state: "downloading", message: DOWNLOAD_MESSAGE });
    expect(out).toBe(`${DOWNLOAD_MESSAGE}\n`);
    expect((await s.info()).browser).toEqual({ state: "downloading", message: DOWNLOAD_MESSAGE });
    p.use({ state: "ready", browser: "Playwright's Chromium" });
    expect(out).toBe(`${DOWNLOAD_MESSAGE}\n`);
    expect((await s.info()).browser).toEqual({ state: "ready", browser: "Playwright's Chromium" });
    s.close();
    expect(p.listeners).toBe(0);
  });

  it("warns, without failing, when no browser can be had", () => {
    let out = "";
    const p = probe();
    startSetup({ deps: { env: { INSPA_AGENT: "fake" }, ...noFiles }, browser: p, out: (t) => (out += t) });
    p.use({ state: "unavailable", reason: "downloading the screenshot browser failed (offline)" });
    expect(out).toBe("! Handoffs will skip screenshots: downloading the screenshot browser failed (offline).\n");
  });

  it("leaves the browser alone with INSPA_SKIP_BROWSER_CHECK=1", async () => {
    const s = startSetup({ deps: { env: { INSPA_AGENT: "fake", INSPA_SKIP_BROWSER_CHECK: "1" }, ...noFiles }, out: () => {} });
    expect((await s.info()).browser).toEqual({ state: "unknown" });
  });
});
