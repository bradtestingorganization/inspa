import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSignInEventSchema, type AgentSignInEvent } from "@inspa/protocol";
import { createAgentSignIn, loginCommand, scrub, SIGN_IN_CANCELLED, SignInRefused, type LoginRunner } from "./agent-sign-in.js";
import { createAgentSignInRoutes } from "./routes/agent-sign-in.js";
import { signInInfo } from "./setup.js";
import { STUB_CLAUDE_BIN, stubClaudeEnv } from "../test/fixtures/stub-claude/index.js";

/** A key shaped like a real one, built at run time (never a literal in the repo). */
const makeKey = () => ["sk", "test", randomBytes(12).toString("hex")].join("-");

let home: string;
let project: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "inspa-signin-home-"));
  project = mkdtempSync(join(tmpdir(), "inspa-signin-proj-"));
  mkdirSync(join(project, ".inspa"), { recursive: true });
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

const readFile = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
};

function setupFor(env: NodeJS.ProcessEnv) {
  return () => signInInfo({ env, readFile, platform: "linux", homeDir: home });
}

/** Every file under `dir`, read as text. */
function allText(dir: string): string {
  let out = "";
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out += statSync(p).isDirectory() ? allText(p) : readFileSync(p, "utf8");
  }
  return out;
}

describe("agent sign-in (#1442)", () => {
  it("runs the agent's own login (a stub, never the real agent), and setup turns signed in", async () => {
    const env = { INSPA_AGENT: "claude", HOME: home };
    const status = setupFor(env);
    expect(status()?.signedIn).toBe(false);
    const ran: Array<{ bin: string; args: string[]; stdin?: string }> = [];
    // The stub agent's login: prints its sign-in page, then writes its own credentials file, as `claude` would.
    const run: LoginRunner = async (cmd, onLine) => {
      ran.push(cmd);
      onLine("Opening https://example.test/oauth/authorize?x=1 in your browser…");
      mkdirSync(join(home, ".claude"), { recursive: true });
      writeFileSync(join(home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "x" } }));
      onLine("Login successful.");
      return { code: 0 };
    };
    const events: AgentSignInEvent[] = [];
    const signIn = createAgentSignIn({ env, status, run, publish: (e) => events.push(AgentSignInEventSchema.parse(e)) });

    const res = await signIn.signIn("claude", {});
    expect(ran).toEqual([{ bin: "claude", args: ["auth", "login"] }]);
    expect(res.signedIn).toBe(true);
    expect(status()?.signedIn).toBe(true);
    expect(events.map((e) => e.state)).toEqual(["started", "waiting", "signed-in"]);
    expect(events[1]?.url).toBe("https://example.test/oauth/authorize?x=1");
  });

  it("says why when the login ends signed out", async () => {
    const env = { INSPA_AGENT: "claude", HOME: home };
    const events: AgentSignInEvent[] = [];
    const signIn = createAgentSignIn({
      env,
      status: setupFor(env),
      run: async (_cmd, onLine) => {
        onLine("Login cancelled.");
        return { code: 1 };
      },
      publish: (e) => events.push(e),
    });
    const res = await signIn.signIn("claude", {});
    expect(res.signedIn).toBe(false);
    expect(events.at(-1)).toEqual({ type: "agent.signin", agent: "claude", state: "failed", message: "Login cancelled." });
  });

  it("refuses another agent than the one in use, and a key Claude Code can't store", async () => {
    const env = { INSPA_AGENT: "claude", HOME: home };
    const signIn = createAgentSignIn({ env, status: setupFor(env), run: async () => ({ code: 0 }), publish: () => {} });
    await expect(signIn.signIn("openai", {})).rejects.toMatchObject({ status: 409 });
    await expect(signIn.signIn("claude", { apiKey: makeKey() })).rejects.toBeInstanceOf(SignInRefused);
    expect(() => loginCommand("cursor", undefined, {})).toThrow(SignInRefused);
  });

  it("a login that takes too long is stopped and says so; a second one can start", async () => {
    const env = { INSPA_AGENT: "claude", HOME: home };
    const events: AgentSignInEvent[] = [];
    let aborted = false;
    const run: LoginRunner = (_cmd, _onLine, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          resolve({ code: null });
        });
      });
    const signIn = createAgentSignIn({ env, status: setupFor(env), run, publish: (e) => events.push(e), timeoutMs: 20 });
    expect((await signIn.signIn("claude", {})).signedIn).toBe(false);
    expect(aborted).toBe(true);
    expect(events.at(-1)).toMatchObject({ state: "failed", message: "The sign-in took too long. Try again." });
    expect((await signIn.signIn("claude", {})).signedIn).toBe(false);
  });

  it("the fake agent's login clears its signed-out fail file", async () => {
    const fail = join(project, "fail");
    writeFileSync(fail, "auth");
    const env = { INSPA_AGENT: "fake", INSPA_FAKE_FAIL_FILE: fail };
    const status = setupFor(env);
    expect(status()?.signedIn).toBe(false);
    const signIn = createAgentSignIn({ env, status, publish: () => {} });
    expect(await signIn.signIn("fake", {})).toEqual({ signedIn: true, message: "Signed in." });
    expect(status()).toBeNull();
  });

  it("scrub takes the key out of anything the agent prints", () => {
    const key = makeKey();
    expect(scrub(`bad key ${key}!`, key)).toBe("bad key [key]!");
    expect(scrub("nothing", undefined)).toBe("nothing");
  });
});

describe("POST /api/agents/:agent/sign-in with an API key (#1442)", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  it("hands the key to the agent on stdin only; it never shows in inspa's files, logs, events or replies", async () => {
    const key = makeKey();
    const env = { INSPA_AGENT: "openai", HOME: home };
    const status = setupFor(env);
    const ran: Array<{ bin: string; args: string[]; stdin?: string }> = [];
    // The stub codex: stores the key in its own auth file (the agent's, not inspa's), and echoes it back in an error line.
    const run: LoginRunner = async (cmd, onLine) => {
      ran.push(cmd);
      const got = (cmd.stdin ?? "").trim();
      onLine(`Using key ${got}`);
      mkdirSync(join(home, ".codex"), { recursive: true });
      writeFileSync(join(home, ".codex", "auth.json"), JSON.stringify({ OPENAI_API_KEY: got }));
      return { code: 0 };
    };
    const events: unknown[] = [];
    const logs: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" "))),
    );
    const out = vi.spyOn(process.stdout, "write").mockImplementation((c: unknown) => (logs.push(String(c)), true));
    const err = vi.spyOn(process.stderr, "write").mockImplementation((c: unknown) => (logs.push(String(c)), true));
    try {
      const signIn = createAgentSignIn({ env, status, run, publish: (e) => events.push(AgentSignInEventSchema.parse(e)) });
      const route = createAgentSignInRoutes({ appUrl: "http://x", editEnabled: false, projectRoot: project, signIn });
      server = createServer((req, res) => {
        const path = new URL(req.url ?? "/", "http://x").pathname;
        if (!route(req, res, path)) {
          res.statusCode = 404;
          res.end();
        }
      });
      await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const res = await fetch(`${base}/api/agents/openai/sign-in`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: key }),
      });
      const text = await res.text();
      expect(res.status).toBe(200);
      expect(JSON.parse(text)).toMatchObject({ signedIn: true });
      // The agent got the key on stdin, never in argv.
      expect(ran).toEqual([{ bin: "codex", args: ["login", "--with-api-key"], stdin: `${key}\n` }]);
      expect(status()?.signedIn).toBe(true);

      // A bad body is refused without quoting it.
      const bad = await fetch(`${base}/api/agents/openai/sign-in`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: key, extra: key }),
      });
      const badText = await bad.text();
      expect(bad.status).toBe(400);

      expect(text).not.toContain(key);
      expect(badText).not.toContain(key);
      expect(JSON.stringify(events)).not.toContain(key);
      expect(logs.join("\n")).not.toContain(key);
      expect(allText(project)).not.toContain(key);
    } finally {
      for (const s of spies) s.mockRestore();
      out.mockRestore();
      err.mockRestore();
    }
  });
});

describe("the login's status and Cancel (#1806)", () => {
  /** A login that prints its page and then waits until it is stopped, as a person who hasn't signed in yet. */
  const waitingRun: LoginRunner = (_cmd, onLine, signal) =>
    new Promise((resolve) => {
      onLine("Opening https://example.test/oauth/authorize in your browser…");
      signal?.addEventListener("abort", () => resolve({ code: null }));
    });

  it("reads running with the sign-in page, then Cancel stops it and says so", async () => {
    const env = { INSPA_AGENT: "claude", HOME: home };
    const events: AgentSignInEvent[] = [];
    const signIn = createAgentSignIn({ env, status: setupFor(env), run: waitingRun, publish: (e) => events.push(e) });
    expect(signIn.status("claude")).toEqual({ state: "idle" });
    expect(signIn.cancel("claude")).toBe(false);
    const pending = signIn.signIn("claude", {});
    await vi.waitFor(() => expect(signIn.status("claude")).toEqual({ state: "running", url: "https://example.test/oauth/authorize" }));
    // A second sign-in while one runs is refused; Cancel for another agent does nothing.
    await expect(signIn.signIn("claude", {})).rejects.toMatchObject({ status: 409 });
    expect(signIn.cancel("openai")).toBe(false);
    expect(signIn.cancel("claude")).toBe(true);
    expect(await pending).toMatchObject({ signedIn: false });
    expect(signIn.status("claude")).toEqual({ state: "failed", message: SIGN_IN_CANCELLED });
    expect(events.at(-1)).toEqual({ type: "agent.signin", agent: "claude", state: "failed", message: SIGN_IN_CANCELLED });
    expect(signIn.cancel("claude")).toBe(false);
  });

  it("the stub claude (a real process, never the real agent): signed out, its own login, then signed in", async () => {
    const config = join(home, "claude-config");
    const env = { ...process.env, ...stubClaudeEnv(config) };
    const status = () => signInInfo({ env, readFile, platform: "linux", homeDir: home });
    expect(status()).toMatchObject({ signedIn: false });
    // The fix the app shows names the button, not a terminal command (ON-7).
    expect(status()?.fix).not.toMatch(/run `claude`|\/login|terminal/);
    expect(loginCommand("claude", undefined, env)).toEqual({ bin: STUB_CLAUDE_BIN, args: ["auth", "login"] });
    const events: AgentSignInEvent[] = [];
    const signIn = createAgentSignIn({ env, status, publish: (e) => events.push(AgentSignInEventSchema.parse(e)) });
    expect(await signIn.signIn("claude", {})).toMatchObject({ signedIn: true });
    expect(events.map((e) => e.state)).toEqual(["started", "waiting", "signed-in"]);
    expect(events[1]?.url).toBe("https://claude.example.test/oauth/authorize?client=stub");
    expect(signIn.status("claude")).toMatchObject({ state: "signed-in" });
    // Its own credentials file, in the test's folder only.
    expect(readFileSync(join(config, ".credentials.json"), "utf8")).toContain("accessToken");
  });

  it("the stub claude's login that fails, and one cancelled while it waits (the process is stopped)", async () => {
    const config = join(home, "claude-config");
    const failing = { ...process.env, ...stubClaudeEnv(config, { fail: true }) };
    const status = () => signInInfo({ env: failing, readFile, platform: "linux", homeDir: home });
    const a = createAgentSignIn({ env: failing, status, publish: () => {} });
    expect(await a.signIn("claude", {})).toMatchObject({ signedIn: false });
    expect(a.status("claude")).toEqual({ state: "failed", message: "Login failed." });

    const slow = { ...process.env, ...stubClaudeEnv(config, { delayMs: 30_000 }) };
    const b = createAgentSignIn({ env: slow, status, publish: () => {} });
    const started = Date.now();
    const pending = b.signIn("claude", {});
    await vi.waitFor(() => expect(b.status("claude")).toMatchObject({ state: "running", url: expect.any(String) }), { timeout: 5_000 });
    expect(b.cancel("claude")).toBe(true);
    expect(await pending).toMatchObject({ signedIn: false });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(b.status("claude")).toEqual({ state: "failed", message: SIGN_IN_CANCELLED });
    expect(status()?.signedIn).toBe(false);
  });
});

describe("GET /api/agents/:agent/sign-in and POST …/cancel (#1806)", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  it("reads where the login is and cancels it over HTTP", async () => {
    const env = { INSPA_AGENT: "claude", HOME: home };
    const signIn = createAgentSignIn({
      env,
      status: setupFor(env),
      run: (_cmd, onLine, signal) =>
        new Promise((resolve) => {
          onLine("Opening https://example.test/oauth in your browser…");
          signal?.addEventListener("abort", () => resolve({ code: null }));
        }),
      publish: () => {},
    });
    const route = createAgentSignInRoutes({ appUrl: "http://x", editEnabled: false, projectRoot: project, signIn });
    server = createServer((req, res) => {
      if (!route(req, res, new URL(req.url ?? "/", "http://x").pathname)) {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agents/claude/sign-in`;
    expect(await (await fetch(base)).json()).toEqual({ state: "idle" });
    const pending = fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    await vi.waitFor(async () => expect(await (await fetch(base)).json()).toEqual({ state: "running", url: "https://example.test/oauth" }));
    expect((await fetch(`${base}/cancel`)).status).toBe(405);
    expect(await (await fetch(`${base}/cancel`, { method: "POST" })).json()).toEqual({ cancelled: true });
    const done = await pending;
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ signedIn: false });
    expect(await (await fetch(base)).json()).toEqual({ state: "failed", message: SIGN_IN_CANCELLED });
    expect(await (await fetch(`${base}/cancel`, { method: "POST" })).json()).toEqual({ cancelled: false });
  });
});
