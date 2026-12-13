/**
 * #1062: the host side of the Cloud UI bundle. A fake Cloud (a local HTTP server) serves a bundle signed with a key
 * generated here at run time; the daemon passes it on unverified, keeps the last verified one in the config dir, says
 * whether the account is paid, and fails fast when Cloud can't be reached. Nothing calls a real Cloud; no key is
 * committed.
 */
import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudStatus, credentialsPath, planOf, writeCredentials } from "./cloud-auth.js";
import { asBundle, bundleCachePath, CLOUD_BUNDLE_PATH, fetchCloudBundle, readBundleCache, writeBundleCache } from "./cloud-bundle.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

let dir = "";
let cloud: Server | undefined;
let server: InspaServer | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-cloud-bundle-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await server?.close();
  server = undefined;
  if (cloud) {
    cloud.closeAllConnections();
    await new Promise<void>((r) => cloud!.close(() => r()));
    cloud = undefined;
  }
  rmSync(dir, { recursive: true, force: true });
});

const env = () => ({ INSPA_CONFIG_DIR: dir });
/** A token built at run time, never a literal. */
const token = () => randomBytes(16).toString("hex");

function signIn(cloudUrl: string, t = token()): string {
  writeCredentials(credentialsPath(env()), {
    cloud: cloudUrl,
    token: t,
    tokenId: "t1",
    tokenName: "test",
    user: { id: "u1", name: "Sam", email: null },
    createdAt: "2026-12-01T00:00:00Z",
  });
  return t;
}

/** The bytes @inspa/editor `signedBytes()` signs: `inspa-cloud-bundle\n<apiVersion>\n<version>\n<code>`. */
const signedText = (b: { apiVersion: number; version: string; code: string }) => `inspa-cloud-bundle\n${b.apiVersion}\n${b.version}\n${b.code}`;

/** A bundle signed with a P-256 key made now: raw r||s, base64, as Cloud signs it. */
function signedBundle() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const b = { apiVersion: 1, version: "2026.12.11-1", code: "export default function mount(api) { api.ready(); }" };
  const sig = createSign("SHA256").update(signedText(b)).sign({ key: privateKey, dsaEncoding: "ieee-p1363" });
  return { ...b, signature: sig.toString("base64") };
}

/** A fake Cloud: `handle` answers every request; `seen` records method, path and Authorization. */
async function fakeCloud(handle: (req: IncomingMessage, res: ServerResponse) => void) {
  const seen: Array<{ method: string; path: string; auth: string | undefined }> = [];
  cloud = createServer((req, res) => {
    seen.push({ method: req.method ?? "", path: new URL(req.url ?? "/", "http://c").pathname, auth: req.headers.authorization });
    handle(req, res);
  });
  await new Promise<void>((r) => cloud!.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(cloud.address() as AddressInfo).port}`, seen };
}

const json = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

describe("planOf (#1062)", () => {
  it("is paid only on a clear yes from Cloud's /api/me", () => {
    expect(planOf({ plan: "paid" })).toBe("paid");
    expect(planOf({ plan: "team" })).toBe("paid");
    expect(planOf({ user: { plan: "trial" } })).toBe("paid");
    expect(planOf({ account: { plan: "editor" } })).toBe("paid");
    expect(planOf({ paid: true })).toBe("paid");
    expect(
      planOf({
        workspaces: [
          { slug: "a", plan: "free" },
          { slug: "b", plan: "team" },
        ],
      }),
    ).toBe("paid");
    for (const me of [
      null,
      "x",
      {},
      { plan: "free" },
      { plan: "Free" },
      { plan: "" },
      { plan: 3 },
      { paid: "yes" },
      { workspaces: [{ plan: "free" }, null] },
      { plan: "canceled" },
    ]) {
      expect(planOf(me), JSON.stringify(me)).toBe("free");
    }
  });

  it("is on GET /api/cloud when Cloud answers, and absent when it can't be read", async () => {
    const { url } = await fakeCloud((req, res) =>
      json(res, 200, { user: { id: "u1", name: "Sam", email: null }, workspaces: [{ slug: "acme", name: "Acme", role: "editor", plan: "team" }] }),
    );
    signIn(url);
    expect(await cloudStatus({ env: env() })).toMatchObject({ signedIn: true, plan: "paid", workspaces: [{ slug: "acme", name: "Acme", role: "editor" }] });
    const offline = await cloudStatus({ env: env(), fetch: (async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch });
    expect(offline).toMatchObject({ signedIn: true, error: expect.any(String) });
    expect(offline).not.toHaveProperty("plan");
    // The protocol describes both answers.
    const cmd = findCommand("GET", "/api/cloud")!;
    expect(cmd.response.safeParse({ signedIn: true, cloud: url, user: { name: "Sam", email: null }, plan: "paid" }).success).toBe(true);
    expect(cmd.response.safeParse({ signedIn: true, cloud: url, user: { name: "Sam", email: null }, plan: "gold" }).success).toBe(false);
  });
});

describe("fetchCloudBundle (#1062)", () => {
  it("passes Cloud's signed bundle on as served, unverified, with the sign-in's token", async () => {
    const bundle = signedBundle();
    const { url, seen } = await fakeCloud((req, res) => json(res, 200, { ...bundle, extra: "dropped" }));
    const t = signIn(url);
    const [status, body] = await fetchCloudBundle({ env: env() });
    expect(status).toBe(200);
    expect(body).toEqual(bundle);
    expect(seen).toEqual([{ method: "GET", path: CLOUD_BUNDLE_PATH, auth: `Bearer ${t}` }]);
    expect(findCommand("GET", "/api/cloud/bundle")!.response.parse(body)).toEqual(bundle);
  });

  it("does not check the signature: a bundle with a wrong or no signature is passed on for the editor to refuse", async () => {
    const bundle = { ...signedBundle(), signature: Buffer.from("not a signature").toString("base64") };
    const { url } = await fakeCloud((req, res) => json(res, 200, bundle));
    signIn(url);
    expect(await fetchCloudBundle({ env: env() })).toEqual([200, bundle]);
    const { signature: _s, ...unsigned } = bundle;
    cloud!.removeAllListeners("request");
    cloud!.on("request", (req: IncomingMessage, res: ServerResponse) => json(res, 200, unsigned));
    expect(await fetchCloudBundle({ env: env() })).toEqual([200, unsigned]);
  });

  it("says why when there is no bundle to fetch", async () => {
    expect(
      await fetchCloudBundle({
        env: env(),
        fetch: (() => {
          throw new Error("must not be asked");
        }) as typeof fetch,
      }),
    ).toEqual([401, { error: expect.stringMatching(/Not signed in/), signIn: true }]);
    let answer: [number, unknown] = [401, {}];
    const { url } = await fakeCloud((req, res) => json(res, answer[0], answer[1]));
    signIn(url);
    expect(await fetchCloudBundle({ env: env() })).toEqual([401, { error: expect.stringMatching(/revoked or has expired/), signIn: true }]);
    answer = [402, { message: "Cloud bundle needs a paid plan" }];
    expect(await fetchCloudBundle({ env: env() })).toEqual([402, { error: "Cloud bundle needs a paid plan" }]);
    answer = [403, {}];
    expect((await fetchCloudBundle({ env: env() }))[0]).toBe(403);
    answer = [500, { error: "boom" }];
    expect(await fetchCloudBundle({ env: env() })).toEqual([502, { error: "Inspa Cloud answered 500" }]);
    answer = [200, { version: "x", code: "" }];
    expect(await fetchCloudBundle({ env: env() })).toEqual([502, { error: "Inspa Cloud's answer isn't a bundle" }]);
  });

  it("fails fast when Cloud can't be reached: nothing listening, or no answer in time", async () => {
    // A port nobody listens on.
    const { url } = await fakeCloud(() => {});
    const closedUrl = url;
    cloud!.closeAllConnections();
    await new Promise<void>((r) => cloud!.close(() => r()));
    cloud = undefined;
    signIn(closedUrl);
    let t0 = Date.now();
    const [down, downBody] = await fetchCloudBundle({ env: env() });
    expect(down).toBe(502);
    expect((downBody as { error: string }).error).toMatch(/Can't reach Inspa Cloud/);
    expect(Date.now() - t0).toBeLessThan(2_000);
    // A Cloud that takes the request and never answers.
    const hung = await fakeCloud(() => {});
    signIn(hung.url);
    t0 = Date.now();
    const [slow] = await fetchCloudBundle({ env: env() }, 300);
    expect(slow).toBe(502);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
});

describe("the bundle cache (#1062)", () => {
  it("keeps the last bundle in the config dir, not the project, readable only by this user", () => {
    const file = bundleCachePath(env());
    expect(file).toBe(join(dir, "cloud-bundle.json"));
    expect(readBundleCache(file)).toBeNull();
    const a = signedBundle();
    writeBundleCache(file, a);
    expect(readBundleCache(file)).toEqual(a);
    const b = { ...signedBundle(), version: "2026.12.12-1" };
    writeBundleCache(file, b);
    expect(readBundleCache(file)).toEqual(b);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
    writeFileSync(file, "{ broken");
    expect(readBundleCache(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ bundle: { version: "x" } }));
    expect(readBundleCache(file)).toBeNull();
  });

  it("asBundle takes only a bundle's own fields", () => {
    expect(asBundle({ apiVersion: 1, version: "v", code: "c", signature: "s", x: 1 })).toEqual({ apiVersion: 1, version: "v", code: "c", signature: "s" });
    expect(asBundle({ apiVersion: 1, version: "v", code: "c" })).toEqual({ apiVersion: 1, version: "v", code: "c" });
    for (const bad of [
      null,
      [],
      { apiVersion: "1", version: "v", code: "c" },
      { apiVersion: 1.5, version: "v", code: "c" },
      { apiVersion: 1, version: "", code: "c" },
      { apiVersion: 1, version: "v" },
      { apiVersion: 1, version: "v", code: "c", signature: 2 },
    ]) {
      expect(asBundle(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("/api/cloud/bundle on the daemon (#1062)", () => {
  it("serves the bundle, the paid plan and the on-disk cache the editor's host calls", async () => {
    const bundle = signedBundle();
    let cloudUp = true;
    const { url } = await fakeCloud((req, res) => {
      if (!cloudUp) return void req.socket.destroy();
      const path = new URL(req.url ?? "/", "http://c").pathname;
      if (path === "/api/me") return json(res, 200, { user: { id: "u1", name: "Sam", email: null }, plan: "paid", workspaces: [] });
      if (path === CLOUD_BUNDLE_PATH) return json(res, 200, bundle);
      json(res, 404, {});
    });
    const t = signIn(url);
    vi.stubEnv("INSPA_CONFIG_DIR", dir);
    const project = join(dir, "project");
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, projectRoot: project });
    const at = (p: string) => new URL(p, server!.url);
    const headers = { "content-type": "application/json", origin: new URL(server.url).origin };

    expect(await (await fetch(at("/api/cloud"))).json()).toMatchObject({ signedIn: true, cloud: url, plan: "paid" });

    const got = await fetch(at("/api/cloud/bundle"));
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(bundle);

    expect(await (await fetch(at("/api/cloud/bundle/cache"))).json()).toEqual({ bundle: null });
    const saved = await fetch(at("/api/cloud/bundle/cache"), { method: "POST", headers, body: JSON.stringify(bundle) });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ ok: true });
    expect(await (await fetch(at("/api/cloud/bundle/cache"))).json()).toEqual({ bundle });
    expect(existsSync(join(dir, "cloud-bundle.json"))).toBe(true);
    expect(existsSync(join(project, ".inspa"))).toBe(false);
    expect(readFileSync(join(dir, "cloud-bundle.json"), "utf8")).not.toContain(t);

    // A real bundle can be megabytes: nothing on the way caps it below the bundle's own limit (8 MB).
    const big = { ...bundle, version: "big", code: `/* ${"x".repeat(2 * 1024 * 1024)} */` };
    const bigSaved = await fetch(at("/api/cloud/bundle/cache"), { method: "POST", headers, body: JSON.stringify(big) });
    expect(bigSaved.status).toBe(200);
    expect(await (await fetch(at("/api/cloud/bundle/cache"))).json()).toEqual({ bundle: big });
    const huge = await fetch(at("/api/cloud/bundle/cache"), {
      method: "POST",
      headers,
      body: JSON.stringify({ ...bundle, code: "x".repeat(9 * 1024 * 1024) }),
    });
    expect(huge.status).toBe(413);
    expect((await fetch(at("/api/cloud/bundle/cache"), { method: "POST", headers, body: JSON.stringify(bundle) })).status).toBe(200);

    // Not a bundle, not JSON, wrong method: refused, cache unchanged.
    expect((await fetch(at("/api/cloud/bundle/cache"), { method: "POST", headers, body: JSON.stringify({ code: "x" }) })).status).toBe(400);
    expect((await fetch(at("/api/cloud/bundle/cache"), { method: "POST", headers, body: "{ nope" })).status).toBe(400);
    expect((await fetch(at("/api/cloud/bundle"), { method: "POST", headers, body: "{}" })).status).toBe(405);
    expect(await (await fetch(at("/api/cloud/bundle/cache"))).json()).toEqual({ bundle });

    // Cloud goes away: the bundle fetch fails fast; the cache still answers.
    cloudUp = false;
    const t0 = Date.now();
    const down = await fetch(at("/api/cloud/bundle"));
    expect(down.status).toBe(502);
    expect(Date.now() - t0).toBeLessThan(6_000);
    expect(await (await fetch(at("/api/cloud/bundle/cache"))).json()).toEqual({ bundle });

    // A cross-origin page can't write the cache.
    const foreign = await fetch(at("/api/cloud/bundle/cache"), {
      method: "POST",
      headers: { ...headers, origin: "https://evil.example" },
      body: JSON.stringify(bundle),
    });
    expect(foreign.status).toBe(403);
  });
});
