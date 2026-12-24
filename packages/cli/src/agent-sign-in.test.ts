// Signing in to the agents, with stand-ins for their programs (../../../e2e/fake-agents.ts), never the real ones.
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getAgentFor, readAgentChoice, resolveAgentSettings, writeSettings } from "@inspa/core";
import { fakeAgents, FAKE_PAGE, type FakeAgents } from "../../../e2e/fake-agents.js";
import { createAgentAccounts, type AccountId, type AgentAccount, type AgentAccounts, type AgentAccountsOptions } from "./agent-sign-in.js";
import { createAgentSignInRoutes } from "./routes/agent-sign-in.js";

let dir: string;
let fakes: FakeAgents;
let env: NodeJS.ProcessEnv;
let accounts: AgentAccounts;

const read = (p: string) => (existsSync(p) && statSync(p).isFile() ? readFileSync(p, "utf8") : undefined);
const make = (more: Partial<AgentAccountsOptions> = {}) => {
  const isFile = (p: string) => p.startsWith(dir) && existsSync(p) && statSync(p).isFile();
  return createAgentAccounts({
    deps: { env, readFile: read, platform: process.platform, homeDir: dir },
    // Only the stand-ins: never an agent this machine has.
    findDeps: { env: { PATH: fakes.bin }, platform: process.platform, homeDir: dir, dataDir: join(dir, "data"), isFile, readDir: () => [] },
    bundled: () => undefined,
    ...more,
  });
};
const now = async (id: AccountId) => (await accounts.list()).find((a) => a.id === id)!;
const until = async (id: AccountId, ok: (a: AgentAccount) => boolean) => {
  for (let i = 0; i < 400; i++) {
    const a = await now(id);
    if (ok(a)) return a;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out: ${JSON.stringify(await now(id))}`);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-signin-"));
  fakes = fakeAgents(dir);
  env = { PATH: process.env.PATH, INSPA_CONFIG_DIR: join(dir, "cfg") };
  accounts = make();
});
afterEach(() => {
  accounts.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe.skipIf(process.platform === "win32")("agent accounts", () => {
  it("signs in through the browser: waiting with the page's address, then who is signed in, and in use", async () => {
    expect(await now("claude")).toMatchObject({ state: "signed-out", inUse: true, detail: "Not signed in" });
    const { done } = accounts.signIn("claude");
    expect(await until("claude", (a) => !!a.url)).toMatchObject({ state: "waiting", url: FAKE_PAGE.claude, detail: "Finish signing in in your browser" });
    expect(() => accounts.signIn("claude")).toThrow(/already signing in/);
    fakes.finish("claude");
    await done;
    expect(await now("claude")).toMatchObject({ state: "ready", inUse: true, detail: "Signed in as ana@example.com, on your own plan", canSignOut: true });
    expect(await accounts.current()).toMatchObject({ agent: "claude", signIn: { signedIn: true } });
  });

  it("takes the code the page shows; a wrong one says so, without the code", async () => {
    fakes.set("claude-code");
    let { done } = accounts.signIn("claude");
    await until("claude", (a) => !!a.takesCode);
    expect(() => accounts.code("claude", "two words")).toThrow(/doesn't look like the code/);
    accounts.code("claude", "wrong1");
    expect(await now("claude")).toMatchObject({ detail: "Checking the code" });
    await done;
    const failed = await now("claude");
    expect(failed).toMatchObject({ state: "signed-out", problem: expect.stringContaining("Claude Code says: Couldn't log in: That code wasn't accepted") });
    expect(failed.problem).not.toContain("wrong1");
    ({ done } = accounts.signIn("claude"));
    await until("claude", (a) => !!a.takesCode);
    accounts.code("claude", " good\n");
    await done;
    expect(await now("claude")).toMatchObject({ state: "ready" });
  });

  it("cancels, times out and fails in words, and each can be tried again", async () => {
    let { done } = accounts.signIn("claude");
    await until("claude", (a) => !!a.url);
    accounts.cancel("claude");
    await done;
    expect(await now("claude")).toMatchObject({ state: "signed-out", problem: "You cancelled signing in." });

    fakes.set("claude-breaks");
    await accounts.signIn("claude").done;
    expect(await now("claude")).toMatchObject({ problem: "Claude Code says: Couldn't log in: No internet connection." });
    fakes.set("claude-breaks", false);

    accounts = make({ timeoutMs: 300 });
    ({ done } = accounts.signIn("codex"));
    await done;
    expect(await now("codex")).toMatchObject({ state: "signed-out", problem: "Signing in took too long. Try again." });
  });

  it("the one that is ready is used when nobody chose; switching holds for every project; signing out signs the tool out", async () => {
    fakes.set("codex-in");
    expect(await now("codex")).toMatchObject({ state: "ready", inUse: true, detail: "Signed in with ChatGPT, on your own plan" });
    expect(readAgentChoice({ env })).toBe("openai");
    const project = join(dir, "app");
    await writeSettings(project, { provider: "claude", model: "opus" });
    // Codex runs it, and not on a Claude model.
    expect(resolveAgentSettings(project, env)).toMatchObject({ provider: "openai", edit: "default" });
    expect(getAgentFor(project, "edit", env).name).toBe("openai");
    await accounts.use("claude");
    expect(resolveAgentSettings(project, env)).toMatchObject({ provider: "claude", edit: "opus" });
    expect((await accounts.current()).signIn).toMatchObject({ signedIn: false });

    await accounts.signOut("codex");
    expect(fakes.has("codex-in")).toBe(false);
    expect(await now("codex")).toMatchObject({ state: "signed-out" });
  });

  it("an agent that isn't here: OpenAI's own installer, run without questions, adds Codex; a failure says what to do", async () => {
    fakes.remove("codex");
    let script = "<html>";
    accounts = make({ fetch: (async () => new Response(script)) as typeof fetch });
    expect(await now("codex")).toMatchObject({ state: "missing", canGet: true, link: expect.stringMatching(/^https:/) });
    expect(() => accounts.signIn("codex")).toThrow("Codex isn't on this computer yet.");
    accounts.get("codex");
    expect(await now("codex")).toMatchObject({ state: "getting" });
    expect(await until("codex", (a) => a.state === "missing")).toMatchObject({
      problem: "Couldn't get Codex from OpenAI. Check your connection, then try again.",
    });
    script = fakes.codexInstaller;
    accounts.get("codex");
    expect(await until("codex", (a) => a.state !== "getting")).toMatchObject({ state: "signed-out" });
  });

  it("an agent too old to say, and a key set for this computer", async () => {
    fakes.set("claude-old");
    expect(await now("claude")).toMatchObject({ state: "unknown", detail: expect.stringContaining("may need an update") });
    env.ANTHROPIC_API_KEY = "set";
    accounts = make();
    const a = await now("claude");
    expect(a).toMatchObject({ state: "ready", detail: "Uses the key set up on this computer" });
    expect(a.canSignOut).toBeUndefined();
  });

  it("asks the agents only their own commands, and reads only Inspa's own files", async () => {
    const files: string[] = [];
    accounts = make({ deps: { env, platform: process.platform, homeDir: dir, readFile: (p) => (files.push(p), read(p)) } });
    await accounts.list();
    expect([...new Set(files)].sort()).toEqual([join(dir, "cfg", "model-keys.json"), join(dir, "cfg", "settings.json")]);
    expect(fakes.runs().sort()).toEqual(["claude auth status", "codex login status"]);
  });

  it("INSPA_AGENT holds: no switching, and the fake agent signs in by clearing its fail file", async () => {
    env.INSPA_AGENT = "claude";
    await expect(accounts.use("codex")).rejects.toMatchObject({ status: 409 });
    env.INSPA_AGENT = "fake";
    env.INSPA_FAKE_FAIL_FILE = join(dir, "fail");
    expect(await accounts.current()).toEqual({ agent: "fake", signIn: null, install: null });
    writeFileSync(env.INSPA_FAKE_FAIL_FILE, "auth");
    expect((await accounts.current()).signIn).toMatchObject({ signedIn: false });
    await accounts.signIn("fake").done;
    expect((await accounts.current()).signIn).toBeNull();
    expect(fakes.runs()).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("POST /api/agents/:agent/sign-in with an API key (#1442)", () => {
  let server: Server | undefined;
  afterEach(() => void server?.close());

  it("hands the key to the agent on stdin only; replies, files and the command line never hold it", async () => {
    const key = ["sk", "test", randomBytes(12).toString("hex")].join("-");
    env.INSPA_AGENT = "openai";
    const route = createAgentSignInRoutes({ appUrl: "http://x", editEnabled: false, projectRoot: dir, accounts });
    server = createServer((req, res) => void (route(req, res, new URL(req.url!, "http://x").pathname) || res.writeHead(404).end()));
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const post = (agent: string, body: unknown) =>
      fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/agents/${agent}/sign-in`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post("claude", {})).status).toBe(409);
    const bad = await post("openai", { apiKey: key, extra: 1 });
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toContain(key);
    const res = await post("openai", { apiKey: key });
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ signedIn: true });
    expect(text).not.toContain(key);
    expect(fakes.runs().join("\n")).not.toContain(key);
    // The stand-in kept what it was given; nothing else did.
    expect(readFileSync(join(dir, "codex-key"), "utf8")).toBe(`${key}\n`);
    for (const f of readdirSync(dir)) if (f !== "codex-key" && statSync(join(dir, f)).isFile()) expect(readFileSync(join(dir, f), "utf8")).not.toContain(key);
  });

  it("adds a model service with a key once the service accepts it, runs the chat with it, and forgets it", async () => {
    const key = randomBytes(12).toString("hex");
    const asked: string[] = [];
    let status = 401;
    const fetch = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ error: `no ${key}` }), { status: url.endsWith("/models") ? 500 : status });
    }) as unknown as typeof globalThis.fetch;
    accounts = make({ fetch });
    expect(await now("zai")).toMatchObject({ state: "no-key", service: true, inUse: false });
    await expect(accounts.use("zai")).rejects.toThrow("Add your Z.ai key first.");
    await expect(accounts.addKey("zai", "two words")).rejects.toThrow(/doesn't look like a key/);
    expect(asked).toEqual([]);
    const refused = await accounts.addKey("zai", key).catch((e: Error) => e.message);
    expect(refused).toMatch(/didn't accept this key/);
    expect(refused).not.toContain(key);
    expect(await now("zai")).toMatchObject({ state: "no-key" });

    status = 200;
    await accounts.addKey("zai", ` ${key}\n`);
    expect(await now("zai")).toMatchObject({ state: "ready", inUse: true, canSignOut: true });
    expect(JSON.stringify(await accounts.list())).not.toContain(key);
    expect(await accounts.current()).toMatchObject({ agent: "zai", signIn: { signedIn: true }, install: { state: "installed" } });
    expect(readAgentChoice({ env })).toBe("zai");
    expect(getAgentFor(dir, "edit", env).name).toBe("zai");

    await accounts.signOut("zai");
    expect(await now("zai")).toMatchObject({ state: "no-key", inUse: true });
    expect(await accounts.current()).toMatchObject({ agent: "zai", signIn: { signedIn: false } });
    expect(readFileSync(join(dir, "cfg", "model-keys.json"), "utf8")).not.toContain(key);
  });
});
