// #1423 (ON-1, editor half): a folder Inspa can't place asks for the address its app runs on.
//   1. Choose a folder with a package.json and no framework: the launcher shows the CLI's what/why/fix and an
//      "Enter the address it runs on" field; entering a running app's address opens the canvas on it.
//   2. The open-folder screen says "the folder of your web app".
// The app is a plain node http server on a free port: nothing is installed and nothing reaches the network.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

/** The first screen on the canvas: a project with no saved canvas is laid out from its routes on the first run. */
const SCREEN = "[data-frame] iframe";

let launcher: E2eLauncher;
let tmp = "";
let running: Server | undefined;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-ask-url-")));
  launcher = await startLauncher();
});

test.afterAll(async () => {
  await launcher?.close();
  await new Promise<void>((resolve) => (running ? running.close(() => resolve()) : resolve()));
  if (tmp) await removeDir(tmp);
});

test("the open-folder screen asks for the folder of your web app", async ({ page }) => {
  await page.goto(launcher.url);
  await expect(page.getByTestId("launcher-open")).toContainText("Choose the folder of your web app on this computer.");
  await expect(page.getByTestId("launcher-open")).not.toContainText("React app");
});

test("a folder Inspa can't place asks for the address its app runs on, and opens the canvas on it", async ({ page }) => {
  test.setTimeout(240_000);
  const dir = join(tmp, "notes");
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "notes", private: true }));
  running = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>Notes</title><h1>Running notes app</h1>");
  });
  await new Promise<void>((resolve) => running!.listen(0, "localhost", () => resolve()));
  const port = (running.address() as AddressInfo).port;

  await page.goto(launcher.url);
  const folder = page.getByLabel("Folder path");
  await folder.fill(dir);
  await folder.press("Enter");

  // The CLI's what/why/fix, and the field under it, with focus in it.
  const alert = page.getByTestId("launcher-error");
  await expect(alert).toContainText(`${dir} doesn't look like an app Inspa can open: Inspa can't tell what kind of app is in it`, { timeout: 60_000 });
  await expect(alert).toContainText("start your dev server yourself and enter the address it runs on.");
  const address = page.getByLabel("Enter the address it runs on");
  await expect(address).toBeVisible();
  await expect(address).toBeFocused();
  await page.getByTestId("launcher-home").screenshot({ path: test.info().outputPath("ask-url.png") });

  // Typed the way a terminal prints it, without the scheme.
  await address.fill(`localhost:${port}`);
  await address.press("Enter");
  await page.waitForURL((to) => to.origin !== new URL(launcher.url).origin, { timeout: 150_000, waitUntil: "commit" });
  await expectInApp(
    page,
    () => expect(page.frameLocator(SCREEN).first().getByRole("heading", { name: "Running notes app" })).toBeVisible({ timeout: 10_000 }),
    120_000,
    SCREEN,
  );
});
