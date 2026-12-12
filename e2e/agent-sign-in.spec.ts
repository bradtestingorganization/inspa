// In-app Sign in for the agent (#1442, PM-Specs-ON › ON-4): the daemon runs the agent's own login, and the composer
// connects with no reload. The agent is the fake one, signed out through its fail file (INSPA_FAKE_FAIL_FILE says
// "auth"); its "login" clears that file, the stub of an agent writing its own credentials. Never the real agent.
//
// The editor's Settings › Agents › Sign in button (#1391, PR #1438) calls the host's `signIn` command, which posts
// `POST /api/agents/:agent/sign-in` and reads the sign-in again. Until that button lands, this spec posts the same
// request from the editor's page (its own origin, as the button would) and reads the sign-in again with Check again.
import type { ChildProcess } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let failFile = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-agent-sign-in-");
  seedWorkspace(app);
  failFile = join(tmpdir(), `${basename(app)}.fake-fail`);
  writeFileSync(failFile, "auth");
  const started = await startInspa(app, { INSPA_FAKE_FAIL_FILE: failFile });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (failFile) rmSync(failFile, { force: true });
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Sign in runs the agent's own login; the composer connects with no reload", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  // Signed out: the composer offers no prompt, only the way to sign in.
  await page.keyboard.press("ControlOrMeta+k");
  const noAgent = page.getByTestId("composer-noagent");
  await expect(noAgent).toBeVisible({ timeout: 15_000 });
  // The row says the agent's own sign-in hint verbatim (#1438): for the fake agent, the daemon's signInInfo fix.
  await expect(noAgent.getByTestId("composer-agent")).toHaveText("No agent");
  await expect(noAgent.getByTestId("composer-signin-fix")).toHaveText(`Delete ${failFile} (INSPA_FAKE_FAIL_FILE), then check again.`);
  await page.screenshot({ path: info.outputPath("signin-before.png") });
  // A marker a reload would wipe.
  await page.evaluate(() => ((window as unknown as { __noReload?: number }).__noReload = 1));

  const result = await page.evaluate(async () => {
    const res = await fetch("/api/agents/fake/sign-in", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    return { status: res.status, body: (await res.json()) as unknown };
  });
  expect(result).toEqual({ status: 200, body: { signedIn: true, message: "Signed in." } });
  expect(existsSync(failFile)).toBe(false);
  // GET /api/setup reports signed in afterwards.
  const setup = await page.evaluate(async () => (await fetch("/api/setup")).json());
  expect(setup).toMatchObject({ agent: "fake", signIn: null });

  await page.getByTestId("composer-recheck").click();
  await expect(noAgent).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", /^Describe a change/);
  expect(await page.evaluate(() => (window as unknown as { __noReload?: number }).__noReload)).toBe(1);
  await page.screenshot({ path: info.outputPath("signin-after.png") });
});

test("another agent than the one in use is refused", async ({ page }) => {
  await page.goto(new URL("/", baseUrl).toString());
  const status = await page.evaluate(async () => {
    const res = await fetch("/api/agents/claude/sign-in", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    return res.status;
  });
  expect(status).toBe(409);
});
