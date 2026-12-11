// Cloud UI slots in the real app (#953; master doc › E15 SY-8 "UI surface" and "Cloud bundle", Decisions › Cloud
// code), on the Ledgerly demo with INSPA_AGENT=fake. Cloud is answered by page.route: nothing calls a real Cloud.
// 1. The default build carries no Cloud public key, so even a paid sign-in leaves the editor exactly as it was.
// 2. A build whose key (VITE_INSPA_CLOUD_PUBLIC_KEY) is generated in this test, at run time: a fake bundle signed with
//    its private half fills every slot without moving the editor's own controls, a bad or missing signature is
//    refused and Settings › Connections says so, a newer slot API says "Update inspa to use Cloud", and sign-out
//    empties the slots. No key is ever committed.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { webcrypto } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
};

const SLOT_IDS = ["slot-canvas-layer", "slot-avatar", "slot-rail-button", "slot-rail-panel"];

test.describe.configure({ mode: "serial" });

test.describe("Cloud UI slots without a built-in key (#953)", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-cloud-slots-");
    seedWorkspace(app, WORKSPACE);
    const started = await startInspa(app);
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (app) await removeDir(app);
  });

  test("a paid sign-in mounts nothing, never fetches the bundle, and the editor works as before", async ({ page }) => {
    const bundleCalls: string[] = [];
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/cloud?**", (route) => route.fulfill({ json: { signedIn: true, cloud: "https://cloud.invalid", plan: "paid" } }));
    await page.route("**/api/cloud", (route) => route.fulfill({ json: { signedIn: true, cloud: "https://cloud.invalid", plan: "paid" } }));
    await page.route("**/api/cloud/bundle**", (route) => {
      bundleCalls.push(route.request().url());
      return route.fulfill({ status: 500, json: { error: "must not be asked" } });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
    // Give the host a focus check too, as a sign-in would.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForTimeout(500);

    for (const id of SLOT_IDS) await expect(page.getByTestId(id)).toHaveCount(0);
    await page.getByTestId("editor-mark").click();
    await expect(page.getByTestId("slot-menu-account")).toHaveCount(0);
    await page.getByTestId("editor-menu-connections").click();
    await expect(page.getByTestId("editor-settings-connections")).toBeVisible();
    await expect(page.getByTestId("editor-conn-cloud")).toHaveCount(0);
    await expect(page.getByTestId("cloud-connection")).toHaveCount(0);
    expect(bundleCalls).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("the editor page can run a verified bundle the way the loader does: a blob module import", async ({ page }) => {
    // The loader's default evaluate (packages/editor/src/cloud/loader.ts) imports the verified code from a blob URL.
    // Nothing on the editor's page (no CSP) may block that, or a signed bundle could never mount.
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
    const mounted = await page.evaluate(async () => {
      const code = "export default (api) => api.version;";
      const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      try {
        const mod = (await import(/* @vite-ignore */ url)) as { default: (api: { version: number }) => number };
        return mod.default({ version: 1 });
      } finally {
        URL.revokeObjectURL(url);
      }
    });
    expect(mounted).toBe(1);
  });
});

// ---- 2. A build with a key generated here ----

interface Bundle {
  apiVersion: number;
  version: string;
  code: string;
  signature?: string;
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const b64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("base64");

/** The fake Cloud bundle: fills each slot through the slot API and nothing else; its clicks land in window.__cloudRuns. */
const BUNDLE_CODE = `
const ran = (what) => { (window.__cloudRuns ||= []).push(what); };
const text = (t) => (el) => { el.textContent = t; };
export default (api) => {
  const off = [
    api.fillCanvasLayer(text("Ada is looking at Invoices")),
    api.fillAvatar(text("AL")),
    api.fillRailPanel({ id: "comments", label: "Team comments", icon: text("C"), panel: text("3 open threads") }),
    api.fillShareButton({ id: "private", label: "Private link…", run: () => ran("private") }),
    api.addMenuItem({ id: "account", label: "Cloud account", run: () => ran("account") }),
  ];
  return () => off.forEach((f) => f());
};
`;

/** Build the editor into a scratch dir with this key built in, the way a release build gets the real one. */
function buildWithKey(outDir: string, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let log = "";
    const child = spawn(
      process.execPath,
      [join(root, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "warn"],
      {
        cwd: join(root, "packages", "ui"),
        env: { ...process.env, VITE_INSPA_CLOUD_PUBLIC_KEY: key },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout.on("data", (b: Buffer) => (log += b.toString()));
    child.stderr.on("data", (b: Buffer) => (log += b.toString()));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`vite build failed (${code}):\n${log}`))));
  });
}

/** What page.route serves for /api/cloud and its bundle endpoints; each test sets it. */
interface FakeCloud {
  signedIn: boolean;
  bundle: Bundle;
  cache: Bundle | null;
  bundleCalls: number;
}

async function fakeCloud(page: Page, cloud: FakeCloud): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/cloud" || url.pathname.startsWith("/api/cloud/"),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const method = route.request().method();
      if (pathname === "/api/cloud") {
        return route.fulfill({ json: cloud.signedIn ? { signedIn: true, cloud: "https://cloud.invalid", plan: "paid" } : { signedIn: false } });
      }
      if (pathname === "/api/cloud/bundle") {
        cloud.bundleCalls++;
        return route.fulfill({ json: cloud.bundle });
      }
      if (pathname === "/api/cloud/bundle/cache") {
        if (method === "POST") {
          cloud.cache = route.request().postDataJSON() as Bundle;
          return route.fulfill({ json: { ok: true } });
        }
        return route.fulfill({ json: { bundle: cloud.cache } });
      }
      return route.fulfill({ status: 404, json: { error: "not faked" } });
    },
  );
}

/** Where the editor's own controls are, to prove a slot filling or emptying moves none of them. */
async function controlBoxes(page: Page): Promise<Record<string, { x: number; y: number; w: number; h: number } | null>> {
  const out: Record<string, { x: number; y: number; w: number; h: number } | null> = {};
  // The rail's own buttons, not the rail: a filled rail slot adds one button after them, so the rail grows at its foot.
  const railButtons = await page
    .locator('[data-testid="editor-rail"] button[data-testid^="rail-"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid") ?? ""));
  for (const id of ["editor-mark", "editor-share", "editor-more", "editor-zoom-pct", "people-island", "editor-frame", ...railButtons]) {
    const el = page.getByTestId(id).first();
    const box = (await el.count()) ? await el.boundingBox() : null;
    out[id] = box ? { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) } : null;
  }
  return out;
}

async function openConnections(page: Page): Promise<void> {
  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-connections").click();
  await expect(page.getByTestId("editor-settings-connections")).toBeVisible();
}

test.describe("Cloud UI slots with a key built in at run time (#953)", () => {
  let app = "";
  let uiDir = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";
  let privateKey: CryptoKey;
  let sign: (b: Omit<Bundle, "signature">) => Promise<Bundle>;

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    privateKey = pair.privateKey;
    const publicKey = b64(await webcrypto.subtle.exportKey("spki", pair.publicKey));
    sign = async (b) => {
      const bytes = new TextEncoder().encode(`inspa-cloud-bundle\n${b.apiVersion}\n${b.version}\n${b.code}`);
      return { ...b, signature: b64(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, bytes)) };
    };
    uiDir = mkdtempSync(join(tmpdir(), "inspa-cloud-ui-"));
    await buildWithKey(uiDir, publicKey);
    app = makeDemoCopy(".e2e-editor-cloud-keyed-");
    seedWorkspace(app, WORKSPACE);
    const started = await startInspa(app, { INSPA_UI_DIR: uiDir });
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (app) await removeDir(app);
    if (uiDir) await removeDir(uiDir);
  });

  test("sign-in to a paid account fills every slot without moving the editor's controls; sign-out empties them", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const cloud: FakeCloud = { signedIn: false, bundle: await sign({ apiVersion: 1, version: "1.0.0", code: BUNDLE_CODE }), cache: null, bundleCalls: 0 };
    await fakeCloud(page, cloud);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
    await page.waitForTimeout(500);

    // Signed out: every slot empty, the bundle never asked for.
    for (const id of SLOT_IDS) await expect(page.getByTestId(id)).toHaveCount(0);
    expect(cloud.bundleCalls).toBe(0);
    const before = await controlBoxes(page);

    // Sign in (the host re-checks on focus): the verified bundle mounts into each slot and is cached.
    cloud.signedIn = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByTestId("slot-canvas-layer")).toHaveText("Ada is looking at Invoices");
    await expect(page.getByTestId("slot-avatar")).toHaveText("AL");
    await expect(page.getByTestId("slot-rail-button")).toBeVisible();
    await expect(page.getByTestId("slot-rail-button")).toHaveAccessibleName("Team comments");
    expect(cloud.cache?.signature).toBe(cloud.bundle.signature);
    // The canvas layer sits inside the canvas world, so it pans with the frames.
    await expect(page.locator('[data-testid="editor-canvas"] [data-testid="slot-canvas-layer"]')).toHaveCount(1);

    const filled = await controlBoxes(page);
    expect(filled).toEqual(before);
    await page.screenshot({ path: test.info().outputPath("cloud-filled.png") });

    await page.getByTestId("slot-rail-button").click();
    await expect(page.getByTestId("slot-rail-panel")).toBeVisible();
    await expect(page.getByTestId("slot-rail-panel-body")).toHaveText("3 open threads");
    await page.getByTestId("slot-rail-button").click();
    await expect(page.getByTestId("slot-rail-panel")).toHaveCount(0);

    await page.getByTestId("editor-share").click();
    await expect(page.getByTestId("editor-share-pop")).toBeVisible();
    await page.getByTestId("slot-share-button").click();
    await page.keyboard.press("Escape");

    await page.getByTestId("editor-mark").click();
    await page.getByTestId("slot-menu-account").click();
    expect(await page.evaluate(() => (window as unknown as { __cloudRuns?: string[] }).__cloudRuns)).toEqual(["private", "account"]);

    await openConnections(page);
    await expect(page.getByTestId("cloud-connection")).toHaveAttribute("data-state", "mounted");
    await expect(page.getByTestId("cloud-connection")).toContainText("Connected · 1.0.0");
    await page.keyboard.press("Escape");

    // Sign out: every slot empties, nothing throws, the editor's controls stay where they were.
    cloud.signedIn = false;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    for (const id of SLOT_IDS) await expect(page.getByTestId(id)).toHaveCount(0);
    await page.getByTestId("editor-mark").click();
    await expect(page.getByTestId("slot-menu-account")).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(await controlBoxes(page)).toEqual(before);
    expect(errors).toEqual([]);
  });

  for (const bad of [
    {
      name: "a wrongly signed bundle",
      says: "Refused: the Cloud bundle's signature doesn't match",
      state: "refused",
      make: async (s: typeof sign) => ({
        ...(await s({ apiVersion: 1, version: "1.0.0", code: BUNDLE_CODE })),
        code: `${BUNDLE_CODE}\nwindow.__tampered = true;`,
      }),
    },
    {
      name: "an unsigned bundle",
      says: "Refused: the Cloud bundle isn't signed by inspa",
      state: "refused",
      make: async () => ({ apiVersion: 1, version: "1.0.0", code: BUNDLE_CODE }),
    },
    {
      name: "a bundle for a newer slot API",
      says: "Update inspa to use Cloud",
      state: "update",
      make: async (s: typeof sign) => s({ apiVersion: 2, version: "2.0.0", code: BUNDLE_CODE }),
    },
  ]) {
    test(`${bad.name} is not mounted, and Settings › Connections says why`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const cloud: FakeCloud = { signedIn: true, bundle: await bad.make(sign), cache: null, bundleCalls: 0 };
      await fakeCloud(page, cloud);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(new URL("/", baseUrl).toString());
      await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
      await expect.poll(() => cloud.bundleCalls).toBeGreaterThan(0);

      await openConnections(page);
      await expect(page.getByTestId("cloud-connection")).toHaveAttribute("data-state", bad.state);
      await expect(page.getByTestId("cloud-connection")).toContainText(bad.says);
      await page.keyboard.press("Escape");
      if (bad.state === "update") await expect(page.getByTestId("cloud-update")).toHaveText("Update inspa to use Cloud");
      for (const id of SLOT_IDS) await expect(page.getByTestId(id)).toHaveCount(0);
      expect(cloud.cache).toBeNull();
      expect(await page.evaluate(() => (window as unknown as { __tampered?: boolean; __cloudRuns?: unknown }).__tampered ?? null)).toBeNull();
      expect(errors).toEqual([]);
    });
  }
});
