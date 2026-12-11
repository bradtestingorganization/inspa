// The Cloud bundle through the real daemon (#1062, the host side of #953; master doc › E15 SY-8 "UI surface" and
// "Cloud bundle", Decisions › Cloud code), on the Ledgerly demo with INSPA_AGENT=fake. Unlike editor-cloud-slots.spec.ts
// nothing is answered by page.route: the editor asks the daemon (`/api/cloud`, `/api/cloud/bundle`,
// `/api/cloud/bundle/cache`), and the daemon asks a fake Cloud on a local port with the computer's sign-in
// (`credentials.json` in INSPA_CONFIG_DIR). The bundle is signed with a key generated here at run time, and the editor
// is built with its public half. No key or token is ever committed.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes, webcrypto } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const b64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("base64");

/** Fills two slots through the slot API and nothing else. */
const BUNDLE_CODE = `
const text = (t) => (el) => { el.textContent = t; };
export default (api) => {
  const off = [api.fillCanvasLayer(text("Ada is looking at Invoices")), api.fillAvatar(text("AL"))];
  return () => off.forEach((f) => f());
};
`;

interface Bundle {
  apiVersion: number;
  version: string;
  code: string;
  signature?: string;
}

/** Build the editor into a scratch dir with this key built in, the way a release build gets the real one. */
function buildWithKey(outDir: string, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let log = "";
    const child = spawn(
      process.execPath,
      [join(root, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "warn"],
      { cwd: join(root, "packages", "ui"), env: { ...process.env, VITE_INSPA_CLOUD_PUBLIC_KEY: key }, stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (b: Buffer) => (log += b.toString()));
    child.stderr.on("data", (b: Buffer) => (log += b.toString()));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`vite build failed (${code}):\n${log}`))));
  });
}

/** What the fake Cloud answers; each test sets it. */
const cloudState = { up: true, plan: "team" as string, bundle: null as Bundle | null, bundleCalls: 0, auth: [] as string[] };

function answerCloud(req: IncomingMessage, res: ServerResponse): void {
  if (!cloudState.up) return void req.socket.destroy();
  const path = new URL(req.url ?? "/", "http://cloud").pathname;
  cloudState.auth.push(req.headers.authorization ?? "");
  const json = (status: number, body: unknown): void => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (path === "/api/me")
    return json(200, { user: { id: "u1", name: "Sam", email: null }, workspaces: [{ slug: "acme", name: "Acme", role: "editor", plan: cloudState.plan }] });
  if (path === "/api/ui-bundle") {
    cloudState.bundleCalls++;
    if (cloudState.plan === "free") return json(402, { message: "Cloud bundle needs a paid plan" });
    return json(200, cloudState.bundle);
  }
  json(404, { error: "not faked" });
}

test.describe.configure({ mode: "serial" });

test.describe("the Cloud bundle served by the daemon (#1062)", () => {
  let app = "";
  let uiDir = "";
  let config = "";
  let cloud: Server | undefined;
  let inspa: ChildProcess | undefined;
  let baseUrl = "";
  let token = "";

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const b = { apiVersion: 1, version: "1.0.0", code: BUNDLE_CODE };
    const bytes = new TextEncoder().encode(`inspa-cloud-bundle\n${b.apiVersion}\n${b.version}\n${b.code}`);
    cloudState.bundle = { ...b, signature: b64(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, bytes)) };
    uiDir = mkdtempSync(join(tmpdir(), "inspa-cloud-daemon-ui-"));
    await buildWithKey(uiDir, b64(await webcrypto.subtle.exportKey("spki", pair.publicKey)));

    cloud = createServer(answerCloud);
    await new Promise<void>((r) => cloud!.listen(0, "127.0.0.1", r));
    config = mkdtempSync(join(tmpdir(), "inspa-cloud-daemon-config-"));
    token = randomBytes(16).toString("hex");
    writeFileSync(
      join(config, "credentials.json"),
      JSON.stringify({
        cloud: `http://127.0.0.1:${(cloud.address() as AddressInfo).port}`,
        token,
        tokenId: "e2e",
        tokenName: "e2e",
        user: { id: "u1", name: "Sam", email: null },
        createdAt: new Date().toISOString(),
      }),
    );

    app = makeDemoCopy(".e2e-cloud-bundle-daemon-");
    seedWorkspace(app, WORKSPACE);
    const started = await startInspa(app, { INSPA_UI_DIR: uiDir, INSPA_CONFIG_DIR: config });
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (cloud) {
      cloud.closeAllConnections();
      await new Promise<void>((r) => cloud!.close(() => r()));
    }
    for (const d of [app, uiDir, config]) if (d) await removeDir(d);
  });

  test("a paid account: the daemon says paid, passes the signed bundle on, the editor mounts it and the cache lands on disk", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });

    // The daemon's own answers, from the editor's origin.
    const status = await page.evaluate(() => fetch("/api/cloud?fresh=1").then((r) => r.json()));
    expect(status).toMatchObject({ signedIn: true, plan: "paid", user: { name: "Sam" } });
    expect(JSON.stringify(status)).not.toContain(token);

    await expect(page.getByTestId("slot-canvas-layer")).toHaveText("Ada is looking at Invoices", { timeout: 15_000 });
    await expect(page.getByTestId("slot-avatar")).toHaveText("AL");
    expect(cloudState.bundleCalls).toBeGreaterThan(0);
    expect(new Set(cloudState.auth)).toEqual(new Set([`Bearer ${token}`]));

    // The editor verified it and asked the daemon to keep it: it is in the config dir, not the project.
    const cacheFile = join(config, "cloud-bundle.json");
    await expect.poll(() => existsSync(cacheFile)).toBe(true);
    expect((JSON.parse(readFileSync(cacheFile, "utf8")) as { bundle: Bundle }).bundle).toEqual(cloudState.bundle);
    expect(readFileSync(cacheFile, "utf8")).not.toContain(token);
    expect(existsSync(join(app, ".inspa", "cloud-bundle.json"))).toBe(false);
    expect(await page.evaluate(() => fetch("/api/cloud/bundle/cache").then((r) => r.json()))).toEqual({ bundle: cloudState.bundle });
    await page.screenshot({ path: test.info().outputPath("cloud-mounted-via-daemon.png") });

    // Cloud goes away: the daemon fails fast, the editor goes offline and empties the slots.
    cloudState.up = false;
    const t0 = Date.now();
    const down = await page.evaluate(() => fetch("/api/cloud/bundle").then((r) => r.status));
    expect(down).toBe(502);
    expect(Date.now() - t0).toBeLessThan(6_000);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByTestId("slot-canvas-layer")).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByTestId("slot-avatar")).toHaveCount(0);
    // The cache still answers offline.
    expect(await page.evaluate(() => fetch("/api/cloud/bundle/cache").then((r) => r.json()))).toEqual({ bundle: cloudState.bundle });
    expect(errors).toEqual([]);
  });

  test("a free account: the daemon says free, and nothing mounts", async ({ page }) => {
    cloudState.up = true;
    cloudState.plan = "free";
    cloudState.bundleCalls = 0;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
    expect(await page.evaluate(() => fetch("/api/cloud?fresh=1").then((r) => r.json()))).toMatchObject({ signedIn: true, plan: "free" });
    // The editor re-reads the sign-in on focus; wait for that answer, not for a fixed time.
    const rechecked = page.waitForResponse((r) => r.url().endsWith("/api/cloud?fresh=1") && r.request().method() === "GET");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect(await (await rechecked).json()).toMatchObject({ signedIn: true, plan: "free" });
    // A free account never asks Cloud for the bundle, so nothing can mount.
    expect(cloudState.bundleCalls).toBe(0);
    await expect(page.getByTestId("slot-canvas-layer")).toHaveCount(0);
    await expect(page.getByTestId("slot-avatar")).toHaveCount(0);
    // Asked directly, Cloud's refusal is passed on.
    expect(await page.evaluate(() => fetch("/api/cloud/bundle").then(async (r) => [r.status, await r.json()]))).toEqual([
      402,
      { error: "Cloud bundle needs a paid plan" },
    ]);
  });
});
