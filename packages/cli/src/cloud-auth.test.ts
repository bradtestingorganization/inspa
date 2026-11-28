// `inspa login|logout|whoami` (#665) against a local fake Inspa Cloud (no real Cloud).
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configDir, normalizeCloudUrl, parseCloudArgs, readCredentials, type CloudDeps } from "./cloud-auth.js";
import { run } from "./index.js";

interface Fake {
  base: string;
  /** What the next polls answer, in order (the last one repeats). */
  polls: { status: number; body: unknown }[];
  starts: { hostname: string }[];
  pollCodes: string[];
  live: Set<string>;
  revoked: string[];
  close: () => Promise<void>;
}

const SECRET = "inp_secret_one";

async function fakeCloud(): Promise<Fake> {
  const fake: Partial<Fake> = { polls: [], starts: [], pollCodes: [], live: new Set([SECRET]), revoked: [] };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    const send = (status: number, b?: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(b === undefined ? "" : JSON.stringify(b));
    };
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (req.method === "POST" && req.url === "/api/cli/login/start") {
      fake.starts!.push(body);
      return send(201, { code: "CODE123", url: `${fake.base}/cli/login?code=CODE123`, expiresAt: new Date(Date.now() + 600_000).toISOString(), interval: 2 });
    }
    if (req.method === "POST" && req.url === "/api/cli/login/poll") {
      fake.pollCodes!.push(body.code);
      const next = fake.polls!.length > 1 ? fake.polls!.shift()! : fake.polls![0]!;
      return send(next.status, next.body);
    }
    if (req.method === "GET" && req.url === "/api/me") {
      if (!bearer || !fake.live!.has(bearer)) return send(401, { error: "unauthorized", message: "Invalid or revoked access token." });
      return send(200, {
        user: { id: "usr_a", name: "Alice", email: "alice@example.com" },
        workspaces: [{ id: "ws_1", name: "Acme", slug: "acme", role: "owner" }],
      });
    }
    if (req.method === "DELETE" && req.url === "/api/tokens/current") {
      if (!bearer || !fake.live!.delete(bearer)) return send(401, { error: "unauthorized", message: "Invalid or revoked access token." });
      fake.revoked!.push(bearer);
      return send(204);
    }
    send(404, { error: "not_found", message: "nope" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  fake.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () => new Promise<void>((r) => server.close(() => r()));
  return fake as Fake;
}

const approved = (secret = SECRET) => ({
  status: 200,
  body: {
    status: "approved",
    secret,
    token: { id: "tok_1", name: "Inspa CLI on studio-mac", createdAt: "2026-11-09T12:00:00Z" },
    user: { id: "usr_a", name: "Alice", email: "alice@example.com" },
  },
});
const pending = { status: 200, body: { status: "pending" } };

let dir: string;
let fake: Fake;
let opened: string[];
let sleeps: number[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-cloud-auth-"));
  fake = await fakeCloud();
  opened = [];
  sleeps = [];
});
afterEach(async () => {
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

function deps(extra: Partial<CloudDeps> = {}): CloudDeps {
  return {
    env: { INSPA_CONFIG_DIR: join(dir, "cfg") },
    openBrowser: (u) => opened.push(u),
    sleep: async (ms) => void sleeps.push(ms),
    hostname: () => "studio-mac",
    ...extra,
  };
}

async function cli(argv: string[], d: CloudDeps = deps()) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, dir, { cloud: d });
  return { code, out, err };
}

const credsFile = () => join(dir, "cfg", "credentials.json");

describe("inspa login", () => {
  it("opens the approval link, polls until approved, stores the token 0600", async () => {
    fake.polls = [pending, pending, approved()];
    const r = await cli(["login", "--cloud", `${fake.base}/`]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(fake.starts).toEqual([{ hostname: "studio-mac" }]);
    expect(opened).toEqual([`${fake.base}/cli/login?code=CODE123`]);
    expect(r.out).toContain(`${fake.base}/cli/login?code=CODE123`);
    expect(fake.pollCodes).toEqual(["CODE123", "CODE123", "CODE123"]);
    expect(sleeps).toEqual([2000, 2000]);
    expect(r.out).toContain(`Signed in to ${fake.base} as Alice <alice@example.com>.`);
    expect(readCredentials(credsFile())).toMatchObject({ cloud: fake.base, token: SECRET, tokenId: "tok_1", user: { id: "usr_a" } });
    if (process.platform !== "win32") {
      expect(statSync(credsFile()).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, "cfg")).mode & 0o777).toBe(0o700);
    }
  });

  it("--no-open prints the link without opening a browser; INSPA_CLOUD_URL is the default cloud", async () => {
    fake.polls = [approved()];
    const r = await cli(["login", "--no-open"], deps({ env: { INSPA_CONFIG_DIR: join(dir, "cfg"), INSPA_CLOUD_URL: fake.base } }));
    expect(r.code).toBe(0);
    expect(opened).toEqual([]);
    expect(r.out).toContain("Open this link in your browser");
  });

  it("logging in again revokes the previous token", async () => {
    fake.live.add("inp_secret_two");
    fake.polls = [approved()];
    expect((await cli(["login", "--cloud", fake.base])).code).toBe(0);
    fake.polls = [approved("inp_secret_two")];
    expect((await cli(["login", "--cloud", fake.base])).code).toBe(0);
    expect(fake.revoked).toEqual([SECRET]);
    expect(readCredentials(credsFile())!.token).toBe("inp_secret_two");
  });

  it("denied, expired and used codes fail without saving anything", async () => {
    for (const [status, body, msg] of [
      [403, { error: "access_denied", message: "denied" }, /cancelled in the browser/],
      [410, { error: "expired", message: "This CLI sign-in code expired." }, /expired/],
      [410, { error: "already_used", message: "This CLI sign-in code was already used." }, /already used/],
    ] as const) {
      fake.polls = [pending, { status, body }];
      const r = await cli(["login", "--cloud", fake.base]);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(msg);
      expect(readCredentials(credsFile())).toBeNull();
    }
  });

  it("says so when Cloud can't be reached", async () => {
    const url = fake.base;
    await fake.close();
    fake.close = async () => {};
    const r = await cli(["login", "--cloud", url]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`Can't reach Inspa Cloud at ${url}`);
  });

  it("validates arguments", async () => {
    expect(parseCloudArgs("login", [])).toEqual({ help: false, open: true });
    expect(parseCloudArgs("login", ["--cloud=https://c.example", "--no-open"])).toEqual({ help: false, open: false, cloud: "https://c.example" });
    expect(() => parseCloudArgs("login", ["--cloud"])).toThrow(/needs a value/);
    expect(() => parseCloudArgs("whoami", ["--cloud", "x"])).toThrow(/Unknown option for inspa whoami/);
    expect(() => parseCloudArgs("logout", ["x"])).toThrow(/Unexpected argument/);
    expect(normalizeCloudUrl("https://c.example/base/")).toBe("https://c.example/base");
    expect(() => normalizeCloudUrl("ftp://c.example")).toThrow(/http/);
    const bad = await cli(["login", "--cloud", "not a url"]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("Usage: inspa login");
    expect((await cli(["login", "--help"])).out).toContain("Usage: inspa login");
  });

  it("finds the config dir like other CLIs", () => {
    expect(configDir({ INSPA_CONFIG_DIR: "/x" }, "linux", "/home/a")).toBe("/x");
    expect(configDir({ XDG_CONFIG_HOME: "/xdg" }, "linux", "/home/a")).toBe(join("/xdg", "inspa"));
    expect(configDir({}, "darwin", "/Users/a")).toBe(join("/Users/a", ".config", "inspa"));
    expect(configDir({ APPDATA: "C:\\AppData" }, "win32", "C:\\Users\\a")).toBe(join("C:\\AppData", "inspa"));
  });
});

describe("inspa whoami / logout", () => {
  it("whoami prints the user and workspaces; logout revokes and deletes; then whoami says signed out", async () => {
    fake.polls = [approved()];
    await cli(["login", "--cloud", fake.base]);

    const who = await cli(["whoami"]);
    expect(who.code).toBe(0);
    expect(who.out).toContain(`Signed in to ${fake.base} as Alice <alice@example.com>`);
    expect(who.out).toContain("acme  Acme (owner)");

    const out = await cli(["logout"]);
    expect(out.code).toBe(0);
    expect(out.out).toContain("revoked");
    expect(fake.revoked).toEqual([SECRET]);
    expect(readCredentials(credsFile())).toBeNull();

    const after = await cli(["whoami"]);
    expect(after.code).toBe(1);
    expect(after.err).toContain("Not signed in");
    expect((await cli(["logout"])).out).toContain("Not signed in");
  });

  it("whoami with a revoked token tells you to log in again; logout still cleans up", async () => {
    fake.polls = [approved()];
    await cli(["login", "--cloud", fake.base]);
    fake.live.clear();
    const who = await cli(["whoami"]);
    expect(who.code).toBe(1);
    expect(who.err).toContain("revoked");
    const out = await cli(["logout"]);
    expect(out.code).toBe(0);
    expect(out.out).toContain("already revoked");
    expect(readCredentials(credsFile())).toBeNull();
  });

  it("logout with Cloud unreachable deletes the file but exits 1 and says the token still works", async () => {
    fake.polls = [approved()];
    await cli(["login", "--cloud", fake.base]);
    await fake.close();
    fake.close = async () => {};
    const out = await cli(["logout"]);
    expect(out.code).toBe(1);
    expect(out.err).toContain("couldn't revoke");
    expect(readCredentials(credsFile())).toBeNull();
  });
});
