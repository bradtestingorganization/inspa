import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMcpServersApi } from "./mcp-servers-api.js";
import { createMcpServers, readServerAt, startable, type McpServers } from "./mcp-servers.js";

let dir: string;
let servers: McpServers;
let web: Server;
let base: string;
/** The bearer the server takes now; null: anyone. */
let takes: string | null;
/** How long a sign-in lasts, in seconds. */
let lasts: number;
let issued: number;
let methods: string[];
/** The name the server gives itself, and its tools. */
let self: { name: string; tools: object[] };

const TOOLS = [
  { name: "search", description: "Finds\n pages", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "delete_page", description: "Deletes one", inputSchema: { type: "object" } },
];
const body = async (req: IncomingMessage) => {
  let s = "";
  for await (const c of req) s += String(c);
  return s;
};

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-mcp-servers-"));
  servers = createMcpServers({ dir });
  takes = null;
  lasts = 3600;
  issued = 0;
  methods = [];
  self = { name: "t", tools: TOOLS };
  web = createServer((req, res) => {
    void (async () => {
      const at = new URL(req.url!, base).pathname;
      const json = (o: unknown, code = 200) => void res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (at === "/.well-known/oauth-authorization-server")
        return json({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      if (at === "/register") return json({ ...JSON.parse(await body(req)), client_id: "inspa-1" }, 201);
      if (at === "/token") {
        const q = new URLSearchParams(await body(req));
        methods.push(q.get("grant_type")!);
        takes = `token-${++issued}`;
        return json({ access_token: takes, token_type: "Bearer", expires_in: lasts, refresh_token: `again-${issued}` });
      }
      if (at !== "/mcp") return json({}, 404);
      if (takes && req.headers.authorization !== `Bearer ${takes}`) return json({ error: "invalid_token" }, 401);
      if (req.method !== "POST") return json({}, 405);
      const m = JSON.parse(await body(req)) as { id?: number; method: string; params?: { protocolVersion?: string } };
      if (m.id === undefined) return void res.writeHead(202).end();
      const result =
        m.method === "initialize"
          ? { protocolVersion: m.params!.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: self.name, version: "1" } }
          : { tools: self.tools };
      json({ jsonrpc: "2.0", id: m.id, result });
    })();
  });
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
});
afterEach(async () => {
  servers.close();
  web.closeAllConnections();
  await new Promise<void>((r) => web.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const file = () => path.join(dir, "mcp-servers.json");

describe("an added server", () => {
  it("answers first, may only read until told otherwise, and is removed", async () => {
    const at = readServerAt({ url: `${base}/mcp`, headers: { "x-key": "k-1" } });
    expect(await servers.add("My boards", at)).toMatchObject({
      id: "my_boards",
      state: "ready",
      may: "read",
      tools: [{ name: "search", about: "Finds pages", reads: true }, { reads: false }],
    });
    expect(await servers.forRun()).toMatchObject([{ id: "my_boards", may: ["search"], mayNot: ["delete_page"], at: { headers: { "x-key": "k-1" } } }]);
    // The page never gets the key.
    expect(JSON.stringify(servers.list())).not.toContain("k-1");
    if (process.platform !== "win32") expect(statSync(file()).mode & 0o777).toBe(0o600);
    await expect(servers.add("Again", at)).rejects.toThrow("already added");
    await servers.allow("my_boards", "all");
    expect((await servers.forRun())[0]!.may).toEqual(["search", "delete_page"]);
    await servers.remove("my_boards");
    expect(await servers.forRun()).toEqual([]);
  });

  it("Storybook's reading tools can be used though it doesn't mark them, and nothing else is guessed", async () => {
    const bare = (name: string) => ({ name, inputSchema: { type: "object" } });
    self = { name: "@storybook/addon-mcp", tools: [bare("docs-list"), bare("review-create"), { ...bare("docs-show"), annotations: { readOnlyHint: false } }] };
    await servers.add("Storybook", { url: `${base}/mcp` });
    expect(await servers.forRun()).toMatchObject([{ may: ["docs-list"], mayNot: ["review-create", "docs-show"] }]);
    await servers.remove("storybook");
    self = { name: "other", tools: [bare("docs-list")] };
    await servers.add("Other", { url: `${base}/mcp` });
    expect(await servers.forRun()).toEqual([]);
  });

  it("isn't kept when it doesn't answer or refuses the key", async () => {
    await expect(servers.add("Gone", { url: `${base}/nothing` })).rejects.toThrow("Nothing answered");
    takes = "right";
    await expect(servers.add("Keyed", { url: `${base}/mcp`, headers: { Authorization: "Bearer wrong" } })).rejects.toThrow("didn't accept the key");
    await expect(servers.add("Program", { command: "inspa-no-such-program" })).rejects.toThrow("isn't on this computer");
    expect(servers.list()).toEqual([]);
  });

  it("is signed in to on its own page, and the sign-in is renewed before a run", async () => {
    takes = "nobody has this";
    const added = await servers.add("Notes", { url: `${base}/mcp` });
    expect(added.state).toBe("sign-in");
    expect(await servers.forRun()).toEqual([]);
    const page = new URL(added.url!);
    const back = new URL(page.searchParams.get("redirect_uri")!);
    // Someone else's answer is not taken.
    expect((await fetch(`${back}?code=x&state=wrong`)).status).toBe(404);
    lasts = 60;
    expect(await (await fetch(`${back}?code=x&state=${page.searchParams.get("state")}`)).text()).toContain("signed in");
    // It ended within the minute, so looking at its tools renewed it once already.
    expect(servers.list()).toMatchObject([{ state: "ready", signedIn: true }]);
    lasts = 3600;
    methods = [];
    const [a, b] = await Promise.all([servers.forRun(), servers.forRun()]);
    expect(methods).toEqual(["refresh_token"]);
    expect(a).toEqual(b);
    expect(a).toMatchObject([{ at: { headers: { Authorization: `Bearer ${takes}` } } }]);
    methods = [];
    await servers.forRun();
    expect(methods).toEqual([]);
    expect(JSON.stringify(servers.list())).not.toContain("token-");
  });

  it("can be a program on this computer, which gets its key and not Inspa's own variables", async () => {
    const sdk = createRequire(import.meta.url).resolve("@modelcontextprotocol/sdk/server/mcp.js");
    const at = (f: string) => pathToFileURL(path.join(path.dirname(sdk).replace(/([\\/])cjs([\\/])/, "$1esm$2"), f)).href;
    const script = path.join(dir, "server.mjs");
    writeFileSync(
      script,
      `import { McpServer } from ${JSON.stringify(at("mcp.js"))};
import { StdioServerTransport } from ${JSON.stringify(at("stdio.js"))};
const s = new McpServer({ name: "p", version: "1" });
s.registerTool("say", { description: process.env.BOARD_KEY + " " + process.env.INSPA_SECRET_TEST, annotations: { readOnlyHint: true } }, () => ({ content: [] }));
await s.connect(new StdioServerTransport());`,
    );
    process.env.INSPA_SECRET_TEST = "leaked";
    try {
      const added = await servers.add("Program", { command: process.execPath, args: [script], env: { BOARD_KEY: "k-2" } });
      expect(added).toMatchObject({ program: true, tools: [{ name: "say", about: "k-2 undefined" }] });
    } finally {
      delete process.env.INSPA_SECRET_TEST;
    }
    expect(readFileSync(file(), "utf8")).toContain("k-2");
  });
});

describe("what may be sent", () => {
  it.each([
    [{ url: "http://far.example/mcp" }, "https://"],
    [{ url: "https://x.example/${HOME}" }, "Fill in"],
    [{ command: "npx", args: ["x", "${KEY}"] }, "settings"],
    [{ command: "npx", args: ["x"], env: { NODE_OPTIONS: "--require x" } }, "can't set"],
    [{}, "Give its address"],
  ])("%j", (at, why) => expect(() => readServerAt(at)).toThrow(why));

  it("npx is started through Windows' shell, and nothing in it can start something else", () => {
    expect(startable("npx", ["-y", "a"], "win32")).toEqual({ command: "cmd", args: ["/c", "npx", "-y", "a"] });
    expect(() => startable("npx", ["a&calc"], "win32")).toThrow();
  });
});

it("the route answers in plain words", async () => {
  const api = createMcpServersApi({}, { servers });
  const host = createServer((req, res) => void (api(req, res, new URL(req.url!, "http://x").pathname) || res.writeHead(404).end()));
  await new Promise<void>((r) => host.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(host.address() as AddressInfo).port}/api/mcp-servers`;
  const post = async (what: string, b: unknown) => {
    const r = await fetch(`${url}/${what}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  try {
    expect(await post("add", { name: "x", at: { url: "nope" } })).toMatchObject({ status: 422, body: { error: expect.stringContaining("https://") } });
    expect((await post("add", { name: "Boards", at: { url: `${base}/mcp` } })).status).toBe(200);
    expect(await (await fetch(url)).json()).toMatchObject({ servers: [{ name: "Boards" }] });
    expect((await post("remove", { id: "boards" })).body).toEqual({ ok: true });
  } finally {
    host.closeAllConnections();
    host.close();
  }
});
