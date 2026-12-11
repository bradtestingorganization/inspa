// Cloud UI slots in the real app (#953 part 2; master doc › E15 SY-8 "UI surface", Decisions › Cloud code), on the
// Ledgerly demo with INSPA_AGENT=fake. This build carries no Cloud public key yet (it comes from the private Cloud repo),
// so even a paid sign-in must leave the editor exactly as it was: the host never asks for the bundle, every slot is
// empty and Settings › Connections has no Cloud line. Cloud is answered by page.route: nothing calls a real Cloud.
// What a signed bundle does once a key is built in is covered with the real Editor and host under jsdom
// (packages/ui/src/editor2/cloudHost.test.tsx, EditorCloudSlots.test.tsx), with a key generated at run time.
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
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
