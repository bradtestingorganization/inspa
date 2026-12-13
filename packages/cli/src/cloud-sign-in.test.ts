// Sign in to inspa Cloud from the editor (#1789): `/api/cloud/sign-in` and `/api/cloud/sign-out` against a local fake
// Cloud (never the real one), checked against @inspa/protocol and against `inspa whoami`.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CloudSignInStartedSchema, CloudSignInStatusSchema, cloudStatusCommand } from "@inspa/protocol";
import { readCredentials, writeCredentials, type CloudDeps } from "./cloud-auth.js";
import { SIGN_IN_CANCELLED, SIGN_IN_EXPIRED } from "./cloud-sign-in.js";
import { createCloudRoutes } from "./routes/cloud.js";
import { run } from "./index.js";

/** Built at run time so no credential-shaped literal is committed. */
const SECRET = ["inp", "fake", String(Date.now())].join("_");

interface FakeCloud {
  base: string;
  polls: { status: number; body: unknown }[];
  live: Set<string>;
  revoked: string[];
  close: () => Promise<void>;
}

function listen(server: http.Server): Promise<string> {
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

async function fakeCloud(): Promise<FakeCloud> {
  const fake = { polls: [] as FakeCloud["polls"], live: new Set<string>(), revoked: [] as string[] } as FakeCloud;
  const server = http.createServer(async (req, res) => {
    for await (const _ of req); // drain the body
    const send = (status: number, b?: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(b === undefined ? "" : JSON.stringify(b));
    };
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (req.method === "POST" && req.url === "/api/cli/login/start") {
      return send(201, { code: "CODE123", url: `${fake.base}/cli/login?code=CODE123`, expiresAt: new Date(Date.now() + 600_000).toISOString(), interval: 1 });
    }
    if (req.method === "POST" && req.url === "/api/cli/login/poll") {
      const next = fake.polls.length > 1 ? fake.polls.shift()! : fake.polls[0]!;
      if (next.status === 200 && (next.body as { status?: string }).status === "approved") fake.live.add(SECRET);
      return send(next.status, next.body);
    }
    if (req.method === "GET" && req.url === "/api/me") {
      if (!bearer || !fake.live.has(bearer)) return send(401, { error: "unauthorized", message: "Invalid or revoked access token." });
      return send(200, { user: { id: "usr_a", name: "Alice", email: "alice@example.com" }, workspaces: [{ name: "Acme", slug: "acme", role: "owner" }] });
    }
    if (req.method === "DELETE" && req.url === "/api/tokens/current") {
      if (!bearer || !fake.live.delete(bearer)) return send(401, { error: "unauthorized" });
      fake.revoked.push(bearer);
      return send(204);
    }
    send(404, { error: "not_found", message: "nope" });
  });
  fake.base = await listen(server);
  fake.close = () => new Promise<void>((r) => server.close(() => r()));
  return fake;
}

const approved = {
  status: 200,
  body: {
    status: "approved",
    get secret() {
      return SECRET;
    },
    token: { id: "tok_1", name: "Inspa CLI on studio-mac" },
    user: { id: "usr_a", name: "Alice", email: "alice@example.com" },
  },
};
const pending = { status: 200, body: { status: "pending" } };

let dir: string;
let cloud: FakeCloud;
let daemon: { base: string; close: () => Promise<void> };

function deps(): CloudDeps {
  return {
    env: { INSPA_CONFIG_DIR: join(dir, "cfg"), INSPA_CLOUD_URL: cloud.base },
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    hostname: () => "studio-mac",
  };
}

async function startDaemon(d: CloudDeps) {
  const route = createCloudRoutes(d)({ appUrl: "http://127.0.0.1:1", editEnabled: false });
  const server = http.createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (!route(req, res, path)) {
      res.writeHead(404);
      res.end();
    }
  });
  const base = await listen(server);
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** Every answer the browser gets: the token must never be in one. */
const seen: string[] = [];
async function call(method: string, path: string) {
  const r = await fetch(`${daemon.base}${path}`, { method });
  const text = await r.text();
  seen.push(text);
  return { status: r.status, body: JSON.parse(text) };
}

/** Poll `GET /api/cloud/sign-in` as the editor would until it leaves `pending`. */
async function settle() {
  for (let i = 0; i < 200; i++) {
    const r = await call("GET", "/api/cloud/sign-in");
    if (r.body.state !== "pending") return r.body;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("still pending");
}

async function cli(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, dir, { cloud: deps() });
  return { code, out, err };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-cloud-sign-in-"));
  cloud = await fakeCloud();
  daemon = await startDaemon(deps());
  seen.length = 0;
});
afterEach(async () => {
  for (const text of seen) {
    expect(text).not.toContain(SECRET);
    expect(text).not.toMatch(/inspa login/);
  }
  await daemon.close();
  await cloud.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("sign in to inspa Cloud from the editor", () => {
  it("POST then GET reaches signed-in, saves what `inspa login` saves, and `inspa whoami` agrees", async () => {
    cloud.polls = [pending, pending, approved];
    expect((await call("GET", "/api/cloud/sign-in")).body).toEqual({ state: "signed-out" });
    const started = await call("POST", "/api/cloud/sign-in");
    expect(started.status).toBe(200);
    expect(CloudSignInStartedSchema.parse(started.body)).toEqual({
      url: `${cloud.base}/cli/login?code=CODE123`,
      code: "CODE123",
      expiresAt: expect.any(String),
    });
    const pendingNow = (await call("GET", "/api/cloud/sign-in")).body;
    expect(CloudSignInStatusSchema.parse(pendingNow).state).toMatch(/pending|signed-in/);
    const done = CloudSignInStatusSchema.parse(await settle());
    expect(done).toEqual({ state: "signed-in", account: { cloud: cloud.base, name: "Alice", email: "alice@example.com" } });
    expect(readCredentials(join(dir, "cfg", "credentials.json"))).toMatchObject({ cloud: cloud.base, token: SECRET, tokenId: "tok_1" });
    const who = await cli(["whoami"]);
    expect(who.code).toBe(0);
    expect(who.out).toContain(`Signed in to ${cloud.base} as Alice <alice@example.com>`);
    const status = await call("GET", "/api/cloud");
    expect(cloudStatusCommand.response.parse(status.body)).toMatchObject({ signedIn: true, workspaces: [{ slug: "acme" }] });
  });

  it("an expired link says so in plain words and saves nothing", async () => {
    cloud.polls = [pending, { status: 410, body: { error: "expired", message: "This sign-in code has expired." } }];
    await call("POST", "/api/cloud/sign-in");
    expect(await settle()).toEqual({ state: "expired", message: SIGN_IN_EXPIRED });
    expect(existsSync(join(dir, "cfg", "credentials.json"))).toBe(false);
    // Signed in meanwhile (`inspa login` in a terminal): the saved sign-in wins over the expired attempt.
    cloud.live.add(SECRET);
    writeCredentials(join(dir, "cfg", "credentials.json"), {
      cloud: cloud.base,
      token: SECRET,
      tokenId: "tok_1",
      tokenName: "n",
      user: { id: "usr_a", name: "Alice", email: null },
      createdAt: new Date().toISOString(),
    });
    expect((await call("GET", "/api/cloud/sign-in")).body.state).toBe("signed-in");
  });

  it("a cancelled sign-in is an error in plain words", async () => {
    cloud.polls = [{ status: 403, body: { error: "denied" } }];
    await call("POST", "/api/cloud/sign-in");
    expect(await settle()).toEqual({ state: "error", message: SIGN_IN_CANCELLED });
  });

  it("a revoked token reads as signed out with a plain message, and /api/cloud asks to sign in", async () => {
    cloud.polls = [approved];
    await call("POST", "/api/cloud/sign-in");
    expect((await settle()).state).toBe("signed-in");
    cloud.live.clear();
    const after = await call("GET", "/api/cloud/sign-in");
    expect(after.body).toEqual({ state: "signed-out", message: expect.stringMatching(/revoked or has expired\. Sign in again\./) });
    const status = await call("GET", "/api/cloud?fresh=1");
    expect(cloudStatusCommand.response.parse(status.body)).toMatchObject({ signedIn: true, signIn: true });
  });

  it("signed out, /api/cloud carries signIn instead of a terminal command", async () => {
    const status = await call("GET", "/api/cloud");
    expect(cloudStatusCommand.response.parse(status.body)).toEqual({ signedIn: false, signIn: true });
  });

  it("POST /api/cloud/sign-out revokes the token and deletes it, as `inspa logout` does", async () => {
    cloud.polls = [approved];
    await call("POST", "/api/cloud/sign-in");
    expect((await settle()).state).toBe("signed-in");
    expect((await call("POST", "/api/cloud/sign-out")).body).toEqual({ ok: true });
    expect(cloud.revoked).toEqual([SECRET]);
    expect(existsSync(join(dir, "cfg", "credentials.json"))).toBe(false);
    expect((await call("GET", "/api/cloud/sign-in")).body).toEqual({ state: "signed-out" });
    expect((await cli(["whoami"])).code).toBe(1);
  });

  it("refuses other methods, and answers 502 in plain words when Cloud can't be reached", async () => {
    expect((await call("DELETE", "/api/cloud/sign-in")).status).toBe(405);
    expect((await call("GET", "/api/cloud/sign-out")).status).toBe(405);
    await cloud.close();
    cloud.close = async () => {};
    const r = await call("POST", "/api/cloud/sign-in");
    expect(r.status).toBe(502);
    expect(r.body.error).toMatch(/Can't reach Inspa Cloud/);
  });
});
