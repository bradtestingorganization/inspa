/** Ink v8 §12.14: the relay to Inspa Cloud's editor-presence room. The browser never gets the access token. */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentialsPath, writeCredentials } from "./cloud-auth.js";
import { createPresenceRelay, projectKeyOf, repoKeyOf, sseParser } from "./presence-relay.js";

let dir = "";
let server: Server | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-presence-"));
});
afterEach(async () => {
  rmSync(dir, { recursive: true, force: true });
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

const env = () => ({ INSPA_CONFIG_DIR: dir, INSPA_CLOUD_WORKSPACE: "acme" });
const SECRET = "not-a-real-token-for-tests";
const ROOM_TOKEN = "room-secret-for-tests";

describe("project keys", () => {
  it("names a checkout by its origin's owner/repo, else its folder", () => {
    expect(repoKeyOf("git@github.com:Acme/Shop.git")).toBe("acme/shop");
    expect(repoKeyOf("https://github.com/acme/shop")).toBe("acme/shop");
    expect(repoKeyOf("ssh://git@host:22/team/app.git/")).toBe("team/app");
    expect(projectKeyOf("/work/My Site", () => null)).toBe("My-Site");
    expect(projectKeyOf("/work/x", () => "https://github.com/a/b.git")).toBe("a/b");
  });

  it("splits a server-sent event stream across chunks", () => {
    const got: string[] = [];
    const feed = sseParser((e, d) => got.push(`${e}=${d}`));
    feed("event: join\nda");
    feed('ta: {"a":1}\n\n: ping\n\nevent: leave\ndata: {}\n\n');
    expect(got).toEqual(['join={"a":1}', "leave={}"]);
  });
});

/** Call a relay through a real local HTTP server and read what the browser would get. */
async function serve(relay: ReturnType<typeof createPresenceRelay>): Promise<string> {
  server = createServer((req, res) => {
    if (req.method === "GET") void relay.stream(req, res);
    else {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => void relay.post(JSON.parse(raw)).then((r) => res.writeHead(r.status).end(JSON.stringify(r.body))));
    }
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}/api/presence`;
}

describe("the relay", () => {
  it("says signed-out (and ends) without `inspa login`", async () => {
    const url = await serve(createPresenceRelay({ env: env(), projectKey: "acme/shop" }));
    const text = await (await fetch(url)).text();
    expect(text).toContain("event: off");
    expect(text).toContain('"reason":"signed-out"');
  });

  it("joins the workspace's room for the project with the token, keeps the room token, forwards posts with it", async () => {
    writeCredentials(credentialsPath(env()), { cloud: "https://cloud.example", token: SECRET, tokenId: "t", tokenName: "n", user: { id: "u" }, createdAt: "2026-11-01T00:00:00Z" });
    const calls: Array<{ url: string; auth: string | undefined; body?: unknown }> = [];
    const fake = (async (input: string | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url: String(input), auth: headers.authorization, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (init?.method === "POST") return new Response("{}", { status: 200 });
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          const e = (s: string) => c.enqueue(new TextEncoder().encode(s));
          e(`event: hello\ndata: ${JSON.stringify({ you: { id: "me1", name: "Sam" }, token: ROOM_TOKEN, members: [{ id: "p2", name: "Maya" }], heartbeatMs: 10000, idleMs: 10000 })}\n\n`);
          e(`event: join\ndata: ${JSON.stringify({ member: { id: "p3", name: "Dev" } })}\n\n`);
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const url = await serve(createPresenceRelay({ env: env(), fetch: fake, projectKey: "acme/shop" }));
    const ctl = new AbortController();
    const res = await fetch(url, { signal: ctl.signal });
    const reader = res.body!.getReader();
    let text = "";
    while (!text.includes("event: join")) text += new TextDecoder().decode((await reader.read()).value);
    expect(calls[0]).toMatchObject({ url: "https://cloud.example/api/w/acme/editor-presence?project=acme%2Fshop", auth: `Bearer ${SECRET}` });
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(ROOM_TOKEN);
    const hello = JSON.parse(/event: hello\ndata: (.*)/.exec(text)![1]!) as { relay: string; members: unknown[]; project: string; workspace: string };
    expect(hello).toMatchObject({ members: [{ name: "Maya" }], project: "acme/shop", workspace: "acme" });

    const posted = await fetch(url, { method: "POST", body: JSON.stringify({ relay: hello.relay, view: { url: "/pricing" }, extra: "dropped" }) });
    expect(posted.status).toBe(200);
    expect(calls[1]).toMatchObject({ auth: `Bearer ${SECRET}`, body: { id: "me1", token: ROOM_TOKEN, view: { url: "/pricing" } } });
    expect(calls[1]!.body).not.toHaveProperty("extra");
    expect((await fetch(url, { method: "POST", body: JSON.stringify({ relay: "nope" }) })).status).toBe(410);
    ctl.abort();
  });
});
