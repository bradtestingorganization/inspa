import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSignInEventSchema, type AgentSignInEvent } from "@inspa/protocol";
import { createAgentSignIn, loginCommand, scrub, SignInRefused, type LoginRunner } from "./agent-sign-in.js";
import { createAgentSignInRoutes } from "./routes/agent-sign-in.js";
import { signInInfo } from "./setup.js";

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
