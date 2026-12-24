// Signing in to Claude Code or Codex with no terminal: from Home, from Agents, and at the message box. The two programs
// are stand-ins (./fake-agents.ts), never the real ones, and "Get it" runs an installer from a local server.
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect as base, test, type Page } from "@playwright/test";
import { fakeAgents, FAKE_PAGE, type FakeAgents } from "./fake-agents.js";
import { makeDemoCopy, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

// Each step starts a program, which a busy machine is slow to do.
const expect = base.configure({ timeout: 40_000 });

test.describe.configure({ mode: "serial", timeout: 180_000 });
test.skip(process.platform === "win32", "the stand-in agents are shell scripts");

/** Answers for opencode.ai inside Inspa's own process, so no key is ever sent anywhere: it takes GOOD_KEY only. */
const GOOD_KEY = `good-${Date.now()}`;
const OPENCODE = `const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://opencode.ai/")) return real(url, init);
  if (String(url).endsWith("/models")) return Response.json({ data: [["glm-5.4", "GLM-5.4"], ["glm-5.3-flash", "GLM-5.3-Flash"]].map(([id, name]) => ({ id, name, type: "chat", release_date: id === "glm-5.4" ? "2026-12-03" : "2026-08-26", modalities: { input: ["text", "image/png"] }, capabilities: { tools: { supported: true } }, cost: { text: { output: { price: 1 } } } })) });
  return new Response("{}", { status: new Headers(init.headers).get("authorization") === "Bearer ${GOOD_KEY}" ? 200 : 401 });
};`;

let launcher: E2eLauncher;
let project = "";
let dir = "";
let fakes: FakeAgents;
let site: Server;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  project = realpathSync(makeDemoCopy(".e2e-agent-sign-in-"));
  dir = realpathSync(mkdtempSync(join(tmpdir(), "inspa-agent-sign-in-")));
  fakes = fakeAgents(dir, ["claude"]);
  site = createServer((_req, res) => res.end(fakes.codexInstaller));
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  launcher = await startLauncher({
    project,
    env: {
      INSPA_AGENT: undefined,
      ANTHROPIC_API_KEY: undefined,
      CLAUDE_CODE_OAUTH_TOKEN: undefined,
      OPENAI_API_KEY: undefined,
      CODEX_API_KEY: undefined,
      INSPA_NO_BUNDLED_AGENT: "1",
      INSPA_CODEX_INSTALL_URL: `http://127.0.0.1:${(site.address() as AddressInfo).port}/install.sh`,
      HOME: dir,
      NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(OPENCODE)}`,
      // npx puts the workspace's own copy of Codex on PATH.
      PATH: [fakes.bin, ...process.env.PATH!.split(delimiter).filter((d) => !existsSync(join(d, "codex")))].join(delimiter),
    },
  });
});

test.afterAll(async () => {
  await launcher?.close();
  site?.close();
  if (project) await removeDir(project);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const row = (page: Page, id: "claude" | "codex" | "opencode") => page.getByTestId(`account-${id}`);
const press = (page: Page, name: string) => page.getByRole("button", { name }).click();

test("Home: neither is ready, so it offers to sign in; get Codex, cancel, a wrong code, the right one", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(launcher.url);
  await expect(page.getByTestId("home-project").first()).toBeVisible();
  const offer = page.getByTestId("home-sign-in");
  await expect(offer).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: info.outputPath("home.png") });
  await offer.getByRole("button", { name: "Sign in" }).click();
  await expect(row(page, "claude")).toHaveAttribute("data-state", "signed-out");
  await expect(row(page, "codex")).toHaveAttribute("data-state", "missing");

  await press(page, "Get it: Codex");
  await expect(row(page, "codex")).toHaveAttribute("data-state", "signed-out");

  await press(page, "Sign in: Claude Code");
  await expect(page.getByRole("link", { name: "Open the sign-in page" })).toHaveAttribute("href", FAKE_PAGE.claude);
  await press(page, "Cancel: Claude Code");
  await expect(row(page, "claude")).toContainText("You cancelled signing in.");

  fakes.set("claude-code");
  await press(page, "Sign in: Claude Code");
  await page.getByLabel("Code from the page").fill("nope");
  await page.screenshot({ path: info.outputPath("home-code.png") });
  await press(page, "Continue");
  await expect(row(page, "claude")).toContainText("That code wasn't accepted");
  await press(page, "Sign in: Claude Code");
  await page.getByLabel("Code from the page").fill("good");
  await press(page, "Continue");
  await expect(page.getByTestId("sign-in")).toHaveCount(0);
  await expect(offer).toHaveCount(0);
  expect(launcher.output()).not.toContain(FAKE_PAGE.claude);
});

test("Agents: sign in to the other one, switch to it, and sign out", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(launcher.url);
  await page.getByTestId("home-settings").click();
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(row(page, "claude")).toContainText("Signed in as ana@example.com, on your own plan");
  await press(page, "Sign in: Codex");
  await expect(page.getByRole("link", { name: "Open the sign-in page" })).toHaveAttribute("href", FAKE_PAGE.codex);
  await page.screenshot({ path: info.outputPath("agents-waiting.png") });
  fakes.finish("codex");
  await press(page, "Use this: Codex");
  await expect(row(page, "codex")).toContainText("In use");
  await page.screenshot({ path: info.outputPath("agents.png") });
  await press(page, "Sign out: Codex");
  await expect(row(page, "codex")).toContainText("everywhere on this computer");
  await row(page, "codex").getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(row(page, "codex")).toHaveAttribute("data-state", "signed-out");
  expect(existsSync(join(dir, "codex-in"))).toBe(false);
});

test("the message box: a message sent signed out offers to sign in there, then goes; one refused later asks again", async ({ page }, info) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(launcher.url);
  await page.getByTestId("home-original").first().click();
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 180_000 });
  // The stand-in runs no message: this answers for the server.
  const sent: string[] = [];
  let answer: object = { type: "error", reason: "cancelled", message: "Stopped" };
  await page.route("**/api/edit", async (route) => {
    sent.push((route.request().postDataJSON() as { prompt: string }).prompt);
    await route.fulfill({ status: 200, contentType: "application/x-ndjson", body: `${JSON.stringify(answer)}\n` });
  });

  await page.getByTestId("composer-input").fill("Make the header calmer");
  await page.keyboard.press("Enter");
  const panel = page.getByTestId("sign-in");
  await expect(panel).toContainText("Your message goes as soon as you are signed in.");
  await expect(row(page, "codex")).toHaveAttribute("data-state", "signed-out");
  // Signing out belongs in Agents, not in the way of a message.
  await expect(panel.getByRole("button", { name: /^Sign out/ })).toHaveCount(0);
  await expect(page.locator(".ed-focus-ring")).toBeHidden();
  await page.screenshot({ path: info.outputPath("message-sign-in.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: info.outputPath("message-sign-in-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
  expect(sent).toEqual([]);
  await press(page, "Sign in: Codex");
  await expect(page.getByRole("link", { name: "Open the sign-in page" })).toBeVisible();
  fakes.finish("codex");
  await expect(panel).toHaveCount(0);
  await expect.poll(() => sent).toEqual(["Make the header calmer"]);

  await page.getByTestId("composer-agent").click();
  await expect(page.getByTestId("composer-agent-codex")).toContainText("In use");
  await page.screenshot({ path: info.outputPath("agent-menu.png") });
  await page.getByTestId("composer-agent-claude").click();
  await expect(page.getByTestId("composer-agent-claude")).toContainText("In use");
  await page.keyboard.press("Escape");

  answer = { type: "error", reason: "agent-failed", message: "The claude agent failed", hint: "You are signed out of Claude Code. Sign in, then try again." };
  await page.getByTestId("composer-input").fill("And the footer");
  await page.keyboard.press("Enter");
  await expect(panel).toContainText("You were signed out.");
  await expect(panel.getByRole("button", { name: "Sign in again: Claude Code" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("message-refused.png") });
});

test("another AI: a key OpenCode refuses, one it takes, a model from the menu, and removing the key", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(launcher.url);
  await page.getByTestId("home-original").first().click();
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("composer-agent").click();
  await page.getByTestId("composer-agent-more").click();
  await press(page, "Add a key: OpenCode");
  const key = page.getByLabel("OpenCode API key");
  await key.fill(`not-${GOOD_KEY}`);
  await key.press("Enter");
  await expect(row(page, "opencode")).toContainText("OpenCode didn't accept this key");
  await page.screenshot({ path: info.outputPath("key-refused.png") });
  await key.fill(GOOD_KEY);
  await key.press("Enter");
  await expect(page.getByTestId("sign-in")).toHaveCount(0);

  await expect(page.getByTestId("composer-agent")).toContainText("GLM-5.3-Flash");
  await page.getByTestId("composer-agent").click();
  await expect(page.getByTestId("composer-agent-opencode")).toContainText("In use");
  await page.screenshot({ path: info.outputPath("models.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: info.outputPath("models-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
  const [saved] = await Promise.all([
    page.waitForRequest((r) => r.method() === "PUT" && r.url().includes("/api/settings")),
    page.getByTestId("composer-model-glm-5.4").click(),
  ]);
  expect(saved.postData()).not.toContain(GOOD_KEY);
  await expect(page.getByTestId("composer-agent")).toContainText("GLM-5.4");
  expect(launcher.output()).not.toContain(GOOD_KEY);
  expect(await page.content()).not.toContain(GOOD_KEY);

  await page.goto(launcher.url);
  await page.getByTestId("home-settings").click();
  await page.getByRole("button", { name: "Set up" }).click();
  await press(page, "Remove key: OpenCode");
  await expect(row(page, "opencode")).toContainText("deletes the key from this computer");
  await page.screenshot({ path: info.outputPath("remove-key.png") });
  await row(page, "opencode").getByRole("button", { name: "Remove key", exact: true }).click();
  await expect(row(page, "opencode")).toHaveAttribute("data-state", "no-key");
});
