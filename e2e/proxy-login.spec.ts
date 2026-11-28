// Playwright project `proxy-login` (derived from this file, see e2e/projects.mjs): each test starts its own
// app behind a cookie login (packages/cli/test/fixtures/compat/login-cookie, a plain Node server) and its own
// `inspa --url <that app>` in an empty project, so the app opens through the local proxy.
//
// E2E for #1449: a designer signs in inside the canvas once, and stays signed in.
// - The canvas shows the app's sign-in page, served from the proxy (not from the dev server's own address).
// - In Interact mode the form is filled in and sent inside the frame; the session cookie the app sets
//   (HttpOnly, SameSite=Lax) is kept by the browser, so the signed-in page shows.
// - The next canvas load (a reload of Inspa) and a navigation inside the app are still signed in; signing
//   out returns to the sign-in page.
// - An app that scopes its cookie to its own name (`Domain=localhost`) and redirects to its own absolute
//   address (`http://localhost:<port>/...`) works too: the proxy points those redirects at itself and drops a
//   `Domain` the browser would refuse at the frame's address (packages/cli/src/proxy/session.ts).
// - Nothing of the session (the cookie's value, the sign-in secret) appears in what `inspa` prints.
// Not checked here: cookies the browser already holds for the dev server's own address, identity providers,
// tokens in localStorage (https://inspa.app/docs/cli.html, "Signing in to your app in the canvas", says why).
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { APP_FRAME, cliBin, git, isWindows, killTree, product, removeDir, seedWorkspace } from "./helpers";

const fixture = join(product, "packages", "cli", "test", "fixtures", "compat", "login-cookie", "server.mjs");
const USER = "dana";
const COOKIE = "login_fixture_session";

interface Running {
  child: ChildProcess;
  url: string;
  log: () => string;
}

/** Start `node <args>` and wait for the URL `pattern` finds in what it prints. */
function start(args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }, pattern: RegExp, what: string): Promise<Running> {
  let log = "";
  const child = spawn(process.execPath, args, {
    cwd: options.cwd,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  return new Promise<Running>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not start in 90s:\n${log}`)), 90_000);
    const onData = (buf: Buffer) => {
      log += buf.toString();
      const m = pattern.exec(log);
      if (m) {
        clearTimeout(timer);
        resolve({ child, url: m[1]!, log: () => log });
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`${what} exited (code ${code}) before starting:\n${log}`));
    });
  });
}

interface Scene {
  app: Running;
  inspa: Running;
  dir: string;
  secret: string;
  /** The dev server's origin, as `inspa` was given it. */
  devOrigin: string;
  /** The proxy's origin, from what `inspa` printed. */
  proxyOrigin: string;
}

const scenes: Scene[] = [];

/** The app with `env` for the fixture script, and `inspa --url` in front of it in a new empty project. */
async function open(env: NodeJS.ProcessEnv): Promise<Scene> {
  // Made up for this run: no sign-in secret is written in the repository.
  const secret = randomBytes(12).toString("base64url");
  const app = await start([fixture], { env: { PORT: "0", LOGIN_FIXTURE_USER: USER, LOGIN_FIXTURE_SECRET: secret, ...env } }, /login-cookie fixture at (http:\/\/[^/\s]+)\//, "the login fixture");
  const dir = mkdtempSync(join(tmpdir(), "inspa-e2e-proxy-login-"));
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "login-cookie-project", private: true }, null, 2)}\n`);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  seedWorkspace(dir);
  const scene: Scene = { app, inspa: undefined as unknown as Running, dir, secret, devOrigin: app.url, proxyOrigin: "" };
  scenes.push(scene);
  scene.inspa = await start(
    [cliBin, "--no-open", "--port", "0", "--url", app.url],
    { cwd: dir, env: { INSPA_AGENT: "fake", INSPA_SKIP_BROWSER_CHECK: "1" } },
    /Inspa is running at (http:\/\/\S+)/,
    "inspa",
  );
  const proxy = /through the Inspa proxy at (http:\/\/[^\s/]+)/.exec(scene.inspa.log())?.[1];
  expect(proxy, scene.inspa.log()).toBeTruthy();
  scene.proxyOrigin = proxy!;
  expect(scene.proxyOrigin).not.toBe(scene.devOrigin);
  return scene;
}

test.afterEach(async () => {
  for (const scene of scenes.splice(0)) {
    if (scene.inspa) await killTree(scene.inspa.child);
    await killTree(scene.app.child);
    await removeDir(scene.dir);
    expect(existsSync(scene.dir), `temp dir ${scene.dir} should be removed`).toBeFalsy();
  }
});

const heading = (frame: FrameLocator) => frame.getByTestId("heading");

/** The app frame's own URL right now. */
function frameUrl(page: Page): string {
  return page.frames().find((f) => f.parentFrame() === page.mainFrame() && f.url() !== "about:blank")?.url() ?? "";
}

/** Open Inspa, switch the canvas to Interact, and sign in through the form in the frame. */
async function signInInCanvas(page: Page, scene: Scene): Promise<FrameLocator> {
  await page.goto(new URL("/?view=editor", scene.inspa.url).toString());
  const frame = page.frameLocator(APP_FRAME);
  // Not signed in: the app sent the frame to its sign-in page, and the frame is still on the proxy.
  await expect(heading(frame)).toHaveText("Sign in", { timeout: 60_000 });
  expect(new URL(frameUrl(page)).origin).toBe(scene.proxyOrigin);
  expect(new URL(frameUrl(page)).pathname).toBe("/login");

  await page.getByRole("button", { name: "Interact", exact: true }).click();
  await frame.locator('input[name="user"]').fill(USER);
  await frame.locator('input[name="secret"]').fill(scene.secret);
  await frame.locator('form[action="/login"] button[type="submit"]').click();
  return frame;
}

/** Signed in on this load, on the next canvas load, and after a navigation inside the app. */
async function expectSignedInAcrossLoads(page: Page, scene: Scene, frame: FrameLocator): Promise<void> {
  await expect(heading(frame)).toHaveText("Home", { timeout: 30_000 });
  await expect(frame.getByTestId("who")).toHaveText(`Signed in as ${USER}`);
  // The redirect after the sign-in kept the frame on the proxy.
  expect(new URL(frameUrl(page)).origin).toBe(scene.proxyOrigin);

  // The next canvas load.
  await page.reload();
  const again = page.frameLocator(APP_FRAME);
  await expect(heading(again)).toHaveText("Home", { timeout: 60_000 });
  await expect(again.getByTestId("who")).toHaveText(`Signed in as ${USER}`);

  // A navigation inside the app.
  await page.getByRole("button", { name: "Interact", exact: true }).click();
  await again.getByRole("link", { name: "Account" }).click();
  await expect(heading(again)).toHaveText("Account", { timeout: 30_000 });
  await expect(again.getByTestId("who")).toHaveText(`Signed in as ${USER}`);
  expect(new URL(frameUrl(page)).origin).toBe(scene.proxyOrigin);
}

/** The session cookie as the browser holds it (Playwright can read HttpOnly cookies; the page cannot). */
async function sessionCookie(page: Page) {
  return (await page.context().cookies()).find((c) => c.name === COOKIE);
}

test("sign in inside the canvas once: the next canvas load and another page are signed in, and sign-out works", async ({ page }) => {
  test.setTimeout(240_000);
  const scene = await open({ LOGIN_FIXTURE_HOST: "127.0.0.1" });
  const frame = await signInInCanvas(page, scene);
  await expectSignedInAcrossLoads(page, scene, frame);

  // The cookie is the app's own: host-only at the frame's address, HttpOnly and SameSite=Lax as the app set it.
  const cookie = await sessionCookie(page);
  expect(cookie).toMatchObject({ domain: new URL(scene.proxyOrigin).hostname, path: "/", httpOnly: true, sameSite: "Lax" });
  // Nothing of the session is in what inspa printed.
  expect(scene.inspa.log()).not.toContain(cookie!.value);
  expect(scene.inspa.log()).not.toContain(scene.secret);

  const app = page.frameLocator(APP_FRAME);
  await app.getByRole("button", { name: "Sign out" }).click();
  await expect(heading(app)).toHaveText("Sign in", { timeout: 30_000 });
  expect(await sessionCookie(page)).toBeUndefined();
  await page.reload();
  await expect(heading(page.frameLocator(APP_FRAME))).toHaveText("Sign in", { timeout: 60_000 });
});

test("an app that scopes its cookie to Domain=localhost and redirects to its own absolute address signs in too", async ({ page }) => {
  test.setTimeout(240_000);
  // The dev server is known as localhost: its cookie says Domain=localhost and its redirects say http://localhost:<port>/...
  const scene = await open({ LOGIN_FIXTURE_HOST: "localhost", LOGIN_FIXTURE_COOKIE_DOMAIN: "localhost", LOGIN_FIXTURE_ABSOLUTE: "1" });
  expect(new URL(scene.devOrigin).hostname).toBe("localhost");
  const frame = await signInInCanvas(page, scene);
  await expectSignedInAcrossLoads(page, scene, frame);

  // The canvas frame is at the proxy's address, where `Domain=localhost` would be refused by the browser:
  // the cookie is kept, host-only, with the app's other attributes.
  const cookie = await sessionCookie(page);
  const frameHost = new URL(scene.proxyOrigin).hostname;
  expect(cookie).toMatchObject({ path: "/", httpOnly: true, sameSite: "Lax" });
  expect(cookie!.domain.replace(/^\./, "")).toBe(frameHost);
  expect(scene.inspa.log()).not.toContain(cookie!.value);
  expect(scene.inspa.log()).not.toContain(scene.secret);
});

// The other cookie kinds an app may use for its session: each is kept as the app set it, and the sign-in holds.
for (const kind of [
  { name: "SameSite=Strict", env: { LOGIN_FIXTURE_SAME_SITE: "Strict" }, expected: { sameSite: "Strict", secure: false } },
  { name: "Secure", env: { LOGIN_FIXTURE_SECURE: "1" }, expected: { sameSite: "Lax", secure: true } },
  { name: "SameSite=None; Secure", env: { LOGIN_FIXTURE_SAME_SITE: "None", LOGIN_FIXTURE_SECURE: "1" }, expected: { sameSite: "None", secure: true } },
] as const) {
  test(`a ${kind.name} session cookie holds in the canvas too`, async ({ page }) => {
    test.setTimeout(240_000);
    const scene = await open({ LOGIN_FIXTURE_HOST: "127.0.0.1", ...kind.env });
    const frame = await signInInCanvas(page, scene);
    await expect(heading(frame)).toHaveText("Home", { timeout: 30_000 });
    expect(await sessionCookie(page)).toMatchObject({ httpOnly: true, ...kind.expected });
    await page.reload();
    await expect(heading(page.frameLocator(APP_FRAME))).toHaveText("Home", { timeout: 60_000 });
  });
}

test("already signed in at a dev server on 127.0.0.1: the canvas is signed in without asking again", async ({ page }) => {
  test.setTimeout(240_000);
  const scene = await open({ LOGIN_FIXTURE_HOST: "127.0.0.1" });
  expect(new URL(scene.devOrigin).hostname).toBe("127.0.0.1");
  // In a plain tab, at the dev server's own address, before Inspa is opened.
  await page.goto(`${scene.devOrigin}/login`);
  await page.locator('input[name="user"]').fill(USER);
  await page.locator('input[name="secret"]').fill(scene.secret);
  await page.locator('form[action="/login"] button[type="submit"]').click();
  await expect(page.getByTestId("who")).toHaveText(`Signed in as ${USER}`);

  // The cookie is for 127.0.0.1, whatever the port: the proxy is on that name too, so the frame is signed in.
  await page.goto(new URL("/?view=editor", scene.inspa.url).toString());
  const frame = page.frameLocator(APP_FRAME);
  await expect(heading(frame)).toHaveText("Home", { timeout: 60_000 });
  await expect(frame.getByTestId("who")).toHaveText(`Signed in as ${USER}`);
  expect(new URL(frameUrl(page)).origin).toBe(scene.proxyOrigin);
});
