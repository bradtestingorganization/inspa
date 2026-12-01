import { Server } from "node:http";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let server: InspaServer | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  server = undefined;
});

/** Make the next `listen` call fail with `code` (like a reserved or busy port), then behave normally. */
function failListenOnce(code: string) {
  const real = Server.prototype.listen;
  const calls: unknown[] = [];
  vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server, ...args: unknown[]) {
    calls.push(args[0]);
    if (calls.length === 1) {
      const err = Object.assign(new Error(`listen ${code}`), { code });
      process.nextTick(() => this.emit("error", err));
      return this;
    }
    return (real as (...a: unknown[]) => Server).apply(this, args);
  });
  return calls;
}

describe("startInspaServer port fallback", () => {
  it.each(["EADDRINUSE", "EACCES"])("moves to the next port when the requested one fails with %s", async (code) => {
    const calls = failListenOnce(code);
    // A high port that is very unlikely to be bound; the stub makes the first attempt fail anyway.
    const requested = 40000 + Math.floor(Math.random() * 20000);
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: requested, maxTries: 50 });
    expect(calls[0]).toBe(requested);
    expect(server.port).toBeGreaterThan(requested);
  });

  it("does not retry on other errors", async () => {
    failListenOnce("EPERM");
    await expect(startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 45678 })).rejects.toMatchObject({
      code: "EPERM",
    });
  });
});

describe("static files for the draft host (DR-7)", () => {
  const get = async (origin?: string) => {
    const { request } = await import("node:http");
    const url = new URL("/index.html", server!.url);
    return new Promise<Record<string, string | string[] | undefined>>((resolve, reject) => {
      request(url, { headers: origin ? { origin } : {} }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.headers));
      })
        .on("error", reject)
        .end();
    });
  };

  it("allows the sandboxed iframe's opaque origin to load them, and nobody else", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0 });
    expect((await get("null"))["access-control-allow-origin"]).toBe("*");
    expect((await get("http://evil.example"))["access-control-allow-origin"]).toBeUndefined();
    expect((await get())["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("GET /api/setup (#184)", () => {
  it("serves the first-run setup status", async () => {
    const info = { agent: "claude", signIn: { signedIn: false, message: "not signed in" }, browser: { state: "checking" } };
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, setup: () => info });
    const res = await fetch(new URL("/api/setup", server.url));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(info);
  });
});

describe("/api/workspace (#327)", () => {
  it("serves the default canvas, saves a layout, and rejects a bad one", async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "inspa-ws-api-"));
    try {
      server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root });
      const url = new URL("/api/workspace", server.url);
      const first = (await (await fetch(url)).json()) as { workspace: { screens: Array<{ route: string }> } };
      expect(first.workspace.screens.map((s) => s.route)).toEqual(["/"]);
      const headers = { "content-type": "application/json", origin: new URL(server.url).origin };
      const ws = { schemaVersion: 2, screens: [{ id: "a", route: "/settings", viewport: "phone", x: 10, y: 20, w: 390, h: 844 }] };
      const put = await fetch(url, { method: "PUT", headers, body: JSON.stringify(ws) });
      expect(put.status).toBe(200);
      expect(JSON.parse(readFileSync(join(root, ".inspa", "workspace.json"), "utf8"))).toEqual(ws);
      expect(((await (await fetch(url)).json()) as { workspace: unknown }).workspace).toEqual(ws);
      const bad = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ screens: 3 }) });
      expect(bad.status).toBe(400);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("GET /api/breakpoints (#395)", () => {
  it("serves the project's declared breakpoints and the element's rule", async () => {
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "inspa-bp-api-"));
    try {
      mkdirSync(join(root, "src"));
      writeFileSync(join(root, "src", "H.css"), ".hdr { gap: 0 }\n@media (max-width: 640px) { .hdr { gap: 4px } }\n");
      writeFileSync(join(root, "src", "H.tsx"), 'import "./H.css";\nexport const H = () => <header className="hdr" />;\n');
      server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root });
      const res = await fetch(new URL(`/api/breakpoints?src=${encodeURIComponent("src/H.tsx:2:24")}`, server.url));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        breakpoints: [{ width: 640, query: "max-width", file: "src/H.css" }],
        rule: { selector: ".hdr", file: "src/H.css" },
      });
      const bare = (await (await fetch(new URL("/api/breakpoints", server.url))).json()) as { rule: unknown };
      expect(bare.rule).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("/api/settings (#524)", () => {
  it("serves the defaults, saves a model per role in .inspa/settings.json, and rejects bad values", async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    for (const k of ["INSPA_AGENT", "INSPA_MODEL", "INSPA_OPTIONS_MODEL", "INSPA_PLAN_MODEL"]) vi.stubEnv(k, "");
    const root = mkdtempSync(join(tmpdir(), "inspa-settings-api-"));
    try {
      server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root });
      const url = new URL("/api/settings", server.url);
      type Body = { settings: Record<string, unknown>; resolved: Record<string, unknown>; providers: Array<{ id: string; available: boolean }> };
      const first = (await (await fetch(url)).json()) as Body;
      expect(first.settings).toEqual({ schemaVersion: 1 });
      expect(first.resolved).toMatchObject({ provider: "claude", edit: "default", options: "default", plan: "default" });
      expect(first.providers.map((p) => [p.id, p.available])).toEqual([
        ["claude", true],
        ["openai", true],
        ["fake", true],
      ]);
      const headers = { "content-type": "application/json", origin: new URL(server.url).origin };
      const put = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ model: "opus", optionsModel: "sonnet" }) });
      expect(put.status).toBe(200);
      expect(((await put.json()) as Body).resolved).toMatchObject({ edit: "opus", options: "sonnet", plan: "opus" });
      expect(JSON.parse(readFileSync(join(root, ".inspa", "settings.json"), "utf8"))).toEqual({ schemaVersion: 1, model: "opus", optionsModel: "sonnet" });
      expect((await fetch(url, { method: "PUT", headers, body: JSON.stringify({ provider: "cursor" }) })).status).toBe(400);
      expect((await fetch(url, { method: "PUT", headers, body: JSON.stringify({ model: "bad model!" }) })).status).toBe(400);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("/api/agent-provider (#241)", () => {
  it("serves the agent's own login by default, saves a provider in the user's config folder (not the project), and names a missing field", async () => {
    const { mkdtempSync, readFileSync, rmSync, existsSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const tmp = mkdtempSync(join(tmpdir(), "inspa-provider-api-"));
    const root = join(tmp, "project");
    vi.stubEnv("INSPA_CONFIG_DIR", join(tmp, "config"));
    try {
      server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: root });
      const url = new URL("/api/agent-provider", server.url);
      const file = join(tmp, "config", "settings.json");
      expect(await (await fetch(url)).json()).toEqual({ provider: { kind: "anthropic" }, label: "Anthropic", problem: null, file });
      const headers = { "content-type": "application/json", origin: new URL(server.url).origin };
      const put = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ kind: "bedrock", region: "eu-west-1" }) });
      expect(put.status).toBe(200);
      expect(await put.json()).toEqual({ provider: { kind: "bedrock", region: "eu-west-1" }, label: "Amazon Bedrock (eu-west-1)", problem: null, file });
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ schemaVersion: 1, agentProvider: { kind: "bedrock", region: "eu-west-1" } });
      expect(existsSync(join(root, ".inspa"))).toBe(false);
      const bad = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ kind: "vertex", region: "us-east5" }) });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toContain('"projectId"');
      expect((await fetch(url, { method: "PUT", headers, body: "{ nope" })).status).toBe(400);
    } finally {
      vi.unstubAllEnvs();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
