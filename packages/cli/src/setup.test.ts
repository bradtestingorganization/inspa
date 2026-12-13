import { describe, expect, it } from "vitest";
import { DOWNLOAD_MESSAGE, type BrowserStatus } from "@inspa/core";
import { SIGN_IN_LINE, startSetup, type BrowserProbe } from "./setup.js";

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
  it("prints nothing about sign-in at startup, and serves the status to the UI (#1453)", () => {
    let out = "";
    const s = startSetup({ deps: { env: {}, ...noFiles }, browser: false, out: (t) => (out += t) });
    expect(out).toBe("");
    // #1806 (ON-7): the fix names the app's Sign in to Claude, not a terminal command.
    expect(SIGN_IN_LINE).toContain("Sign in to Claude");
    expect(SIGN_IN_LINE).not.toContain("`claude`");
    expect(s.info()).toMatchObject({ agent: "claude", signIn: { signedIn: false, fix: expect.stringContaining("Sign in to Claude") } });
  });

  it("reads sign-in again on every request: signing in after startup shows without a restart (#1453)", () => {
    const files: Record<string, string> = {};
    const readFile = (p: string): string | undefined => files[p.replace(/\\/g, "/")];
    const s = startSetup({ deps: { env: {}, readFile, homeDir: "/home/d", platform: "linux" }, browser: false, out: () => {} });
    expect(s.info().signIn).toMatchObject({ signedIn: false });
    files["/home/d/.claude/.credentials.json"] = JSON.stringify({ claudeAiOauth: { accessToken: "x" } });
    expect(s.info().signIn).toMatchObject({ signedIn: true });
  });

  it("serves signed in, or no sign-in for the fake agent, and prints nothing", () => {
    let out = "";
    const a = startSetup({ deps: { env: { ANTHROPIC_API_KEY: "sk" }, ...noFiles }, browser: false, out: (t) => (out += t) });
    expect(a.info().signIn).toMatchObject({ signedIn: true });
    const b = startSetup({ deps: { env: { INSPA_AGENT: "fake" }, ...noFiles }, browser: false, out: (t) => (out += t) });
    expect(b.info()).toMatchObject({ agent: "fake", signIn: null });
    expect(out).toBe("");
  });

  it("checks OpenAI Codex sign-in when INSPA_AGENT=openai (#530), without a startup line", () => {
    let out = "";
    const a = startSetup({ deps: { env: { INSPA_AGENT: "openai" }, ...noFiles }, browser: false, out: (t) => (out += t) });
    expect(a.info()).toMatchObject({ agent: "openai", signIn: { signedIn: false, fix: expect.stringContaining("codex login") } });
    const b = startSetup({ deps: { env: { INSPA_AGENT: "openai", OPENAI_API_KEY: "sk" }, ...noFiles }, browser: false, out: (t) => (out += t) });
    expect(b.info().signIn).toMatchObject({ signedIn: true });
    expect(out).toBe("");
  });

  it("names the cloud provider the agent runs through, and a misconfigured one gets its own fix (#241)", () => {
    const files: Record<string, string> = {};
    const readFile = (p: string): string | undefined => files[p.replace(/\\/g, "/")];
    const deps = { env: { INSPA_CONFIG_DIR: "/cfg" }, readFile, homeDir: "/home/d", platform: "linux" };
    files["/cfg/settings.json"] = JSON.stringify({ agentProvider: { kind: "bedrock", region: "eu-west-1" } });
    const s = startSetup({ deps, browser: false, out: () => {} });
    expect(s.info().signIn).toEqual({ signedIn: true, message: "Claude Code is signed in through Amazon Bedrock (eu-west-1)." });
    files["/cfg/settings.json"] = JSON.stringify({ agentProvider: { kind: "vertex", region: "us-east5" } });
    const off = s.info().signIn;
    expect(off).toMatchObject({ signedIn: false, message: expect.stringContaining('"projectId"'), fix: expect.stringContaining("Google Cloud project id") });
    expect(off?.fix).not.toContain("`claude`");
  });

  it("does no browser work at startup: the browser is unknown until a screenshot resolves it (#1451)", () => {
    let out = "";
    const p = probe();
    const s = startSetup({ deps: { env: { INSPA_AGENT: "fake" }, ...noFiles }, browser: p, out: (t) => (out += t) });
    expect(s.info().browser).toEqual({ state: "unknown" });
    expect(out).toBe("");
    // Step shots may resolve it at their first screenshot.
    expect(p.onDemand).toBe(true);
    s.close();
  });

  it("prints the one download line when the first screenshot has to download the browser", () => {
    let out = "";
    const p = probe();
    const s = startSetup({ deps: { env: { INSPA_AGENT: "fake" }, ...noFiles }, browser: p, out: (t) => (out += t) });
    p.use({ state: "checking" }, { state: "downloading", message: DOWNLOAD_MESSAGE });
    expect(out).toBe(`${DOWNLOAD_MESSAGE}\n`);
    expect(s.info().browser).toEqual({ state: "downloading", message: DOWNLOAD_MESSAGE });
    p.use({ state: "ready", browser: "Playwright's Chromium" });
    expect(out).toBe(`${DOWNLOAD_MESSAGE}\n`);
    expect(s.info().browser).toEqual({ state: "ready", browser: "Playwright's Chromium" });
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

  it("leaves the browser alone with INSPA_SKIP_BROWSER_CHECK=1", () => {
    const s = startSetup({ deps: { env: { INSPA_AGENT: "fake", INSPA_SKIP_BROWSER_CHECK: "1" }, ...noFiles }, out: () => {} });
    expect(s.info().browser).toEqual({ state: "unknown" });
  });
});
