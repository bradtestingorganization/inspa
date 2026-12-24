import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLinkCommand, readLinkCommand, shareStateCommand, type ShareState } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FakeCloud, LINK, startFakeCloud } from "../../../../e2e/fake-cloud.js";
import { shareRoutes } from "./share.js";
import type { RouteContext } from "./types.js";

let dir: string;
let root: string;
let cloud: FakeCloud;
let daemon: Server;
let base: string;
let now: () => number;

beforeEach(async () => {
  now = Date.now;
  dir = mkdtempSync(join(tmpdir(), "inspa-share-"));
  // A design's own copy of the project: links belong to the project.
  root = join(dir, "shop", ".inspa", "worktrees", "blue");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "index.html"), "<!doctype html><html><head><title>Shop</title></head><body><h1>Shop</h1></body></html>");
  writeFileSync(join(root, "about.html"), "<!doctype html><html><head></head><body>About</body></html>");
  cloud = await startFakeCloud();
  const route = shareRoutes({ env: { INSPA_CONFIG_DIR: join(dir, "config"), INSPA_CLOUD_URL: cloud.url } })({ projectRoot: root } as RouteContext);
  daemon = createServer((req, res) => void (route(req, res, req.url!.split("?")[0]!) || res.writeHead(404).end()));
  await new Promise<void>((r) => daemon.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`;
});
afterEach(async () => {
  Date.now = now;
  await call("POST", "/sign-in", { action: "cancel" });
  daemon.close();
  cloud.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, path = "", body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${base}/api/share${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
const state = async () => shareStateCommand.response.parse((await call("GET")).json) as ShareState;

async function signIn(): Promise<void> {
  await call("POST", "/sign-in", { action: "start" });
  cloud.allowed = true;
  // The daemon asks Cloud at most once per interval: the clock moves instead of the test waiting.
  Date.now = () => now() + 5000;
  expect((await state()).account).toEqual({ name: "Bo", email: "bo@inspa.invalid" });
}

const page = (route: string, name = "Home") => ({ name, route, width: 1280, height: 800 });

describe("share links", () => {
  it("signs in on Cloud's own page, and the token never leaves the daemon", async () => {
    expect(await state()).toEqual({ project: "shop", buildsWithData: false, account: null, waiting: null, problem: null, links: [] });
    const started = await call("POST", "/sign-in", { action: "start" });
    expect(started.json.waiting).toEqual({ url: `${cloud.url}/allow` });
    await signIn();
    expect(JSON.stringify((await call("GET")).json)).not.toContain(cloud.token);
    expect(readFileSync(join(dir, "config", "credentials.json"), "utf8")).toContain(cloud.token);
    await call("POST", "/sign-in", { action: "sign-out" });
    expect((await state()).account).toBeNull();
  });

  it("makes nothing while signed out", async () => {
    const r = await call("POST", "/links", { pages: [page("/")] });
    expect([r.status, r.json]).toEqual([401, { error: "Sign in to Inspa Cloud first." }]);
  });

  it("sends the built files once: an update sends what changed", async () => {
    await signIn();
    const made = await call("POST", "/links", { pages: [page("/"), page("/about?state=x", "About"), page("/gone", "Gone")], title: "Shop", comments: true });
    expect(made.status).toBe(200);
    const { link, leftOut } = createLinkCommand.response.parse(made.json);
    expect(link.url).toBe(`${cloud.url}/p/${LINK}`);
    expect(leftOut).toEqual(["Gone"]);
    const [version] = cloud.versions;
    expect(version).toMatchObject({
      project: "shop",
      kind: "pages",
      pages: [
        { name: "Home", src: "app/index.html" },
        { name: "About", src: "app/about.html?state=x" },
      ],
    });
    for (const f of version!.files as Array<{ sha: string; size: number }>) {
      const data = cloud.blobs.get(f.sha)!;
      expect([createHash("sha256").update(data).digest("hex"), data.length]).toEqual([f.sha, f.size]);
    }
    expect(cloud.blobs.size).toBe(2);
    writeFileSync(join(root, "about.html"), "<!doctype html><html><head></head><body>About us</body></html>");
    await call("POST", "/links", { pages: [page("/")], link: LINK, note: "Warmer" });
    expect(cloud.blobs.size).toBe(3);
    expect(cloud.published[1]).toEqual({ share: LINK, note: "Warmer" });
    expect((await state()).links).toHaveLength(1);
  });

  it("says why a design can't be shared, and sends nothing", async () => {
    await signIn();
    const key = ["sk", "live", "x".repeat(4), "9f8e7d6c5b4a39281706f5e4"].join("_");
    writeFileSync(join(root, "pay.js"), `const k = "${key}";\n`);
    const r = await call("POST", "/links", { pages: [page("/")] });
    expect(r.status).toBe(409);
    expect(r.json.error).toMatch(/what looks like a key[\s\S]*app\/pay\.js:1/);
    expect(r.json.error).not.toContain(key);
    expect([cloud.versions, cloud.blobs.size]).toEqual([[], 0]);
  });

  it("reads and answers comments, and passes on Cloud's own words", async () => {
    await signIn();
    expect(readLinkCommand.response.parse((await call("GET", `/links/${LINK}`)).json).thread[0]).toMatchObject({ author: "Ana", place: { what: "Shop" } });
    await call("POST", `/links/${LINK}/comments`, { parent: "c1", body: "Done" });
    expect(cloud.comments).toEqual([{ parent: "c1", body: "Done" }]);
    expect(await call("GET", "/links/zzzzzzzzzz")).toEqual({ status: 404, json: { error: "This link is gone." } });
    expect((await call("PATCH", `/links/${LINK}`, { password: "abcde" })).status).toBe(400);
    await call("PATCH", `/links/${LINK}`, { version: 1, expiresAt: null });
    expect(cloud.changed).toEqual([{ version: 1, expiresAt: null }]);
  });

  it("asks for a new sign-in when this one has ended", async () => {
    await signIn();
    cloud.token = "another";
    expect(await state()).toMatchObject({ account: null, problem: "Your sign-in to Inspa Cloud has ended. Sign in again." });
  });
});
