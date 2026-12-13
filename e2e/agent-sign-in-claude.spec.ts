// Sign in to Claude with no terminal (#1806, PM-Specs-ON › ON-3, ON-7): the agent is Claude Code, signed out, and its
// login is the stub `claude` (packages/cli/test/fixtures/stub-claude, never the real agent): signed out until its own
// `claude auth login` writes its credentials, then signed in. The daemon runs that login (`POST
// /api/agents/claude/sign-in`), says where it is (`GET`, the sign-in page it printed), and can Cancel it.
//
// The composer's and Settings' Sign in to Claude buttons are the editor's (#1933, which reuses this stub); until they
// call the route, this spec posts the same request from the editor's page (its own origin, as the button will), then
// Check again, then sends a prompt. The stub is first on PATH, so the prompt's run starts it too (and fails: no agent).
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { signInHint } from "@inspa/agents";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

/** The stub `claude` (a file, not an import: packages talk through their public exports). */
const STUB_CLAUDE_DIR = fileURLToPath(new URL("../packages/cli/test/fixtures/stub-claude/", import.meta.url));

let app = "";
let tmp = "";
let config = "";
let log = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-agent-sign-in-claude-");
  seedWorkspace(app);
  tmp = mkdtempSync(join(tmpdir(), "inspa-signin-claude-"));
  config = join(tmp, "claude-config");
  log = join(tmp, "stub-claude.log");
  const started = await startInspa(app, {
    // As the fixture's stubClaudeEnv: Claude Code, signed out in `config`, its login the stub (slow enough to Cancel).
    INSPA_AGENT: "claude",
    INSPA_AGENT_LOGIN_BIN: join(STUB_CLAUDE_DIR, "claude"),
    CLAUDE_CONFIG_DIR: config,
    ANTHROPIC_API_KEY: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    CLAUDE_CODE_USE_BEDROCK: "",
    CLAUDE_CODE_USE_VERTEX: "",
    STUB_CLAUDE_LOGIN_DELAY_MS: "2500",
    STUB_CLAUDE_LOG: log,
    PATH: `${STUB_CLAUDE_DIR}${delimiter}${process.env.PATH}`,
    INSPA_CONFIG_DIR: join(tmp, "cfg"),
  });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

type Status = { state: string; url?: string; message?: string };

test("Cancel stops the login while it waits on the browser; still signed out", async ({ page }) => {
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  const statusNow = () => page.evaluate(async () => (await (await fetch("/api/agents/claude/sign-in")).json()) as Status);
  expect(await statusNow()).toEqual({ state: "idle" });
  const pending = page.evaluate(async () => {
    const res = await fetch("/api/agents/claude/sign-in", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    return { status: res.status, body: (await res.json()) as { signedIn: boolean } };
  });
  await expect.poll(statusNow).toEqual({ state: "running", url: "https://claude.example.test/oauth/authorize?client=stub" });
  const cancelled = await page.evaluate(async () =>
    (await fetch("/api/agents/claude/sign-in/cancel", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json(),
  );
  expect(cancelled).toEqual({ cancelled: true });
  expect(await pending).toMatchObject({ status: 200, body: { signedIn: false } });
  expect(await statusNow()).toEqual({ state: "failed", message: "Sign-in cancelled." });
  expect(existsSync(join(config, ".credentials.json"))).toBe(false);
});

test("from the composer's sign-in line to a sent prompt, with no terminal and no reload", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("ControlOrMeta+k");
  const noAgent = page.getByTestId("composer-noagent");
  await expect(noAgent).toBeVisible({ timeout: 15_000 });
  // The line names the app's Sign in to Claude, never a terminal command (ON-7).
  const fix = noAgent.getByTestId("composer-signin-fix");
  await expect(fix).toHaveText(signInHint("claude"));
  await expect(fix).not.toContainText("run `claude`");
  await expect(fix).not.toContainText("/login");
  await page.screenshot({ path: info.outputPath("claude-signin-before.png") });
  await page.evaluate(() => ((window as unknown as { __noReload?: number }).__noReload = 1));

  // Sign in to Claude: the daemon runs Claude Code's own login (the stub), which prints its page and then signs in.
  const pending = page.evaluate(async () => {
    const res = await fetch("/api/agents/claude/sign-in", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    return { status: res.status, body: (await res.json()) as { signedIn: boolean } };
  });
  await expect
    .poll(() => page.evaluate(async () => (await (await fetch("/api/agents/claude/sign-in")).json()) as Status))
    .toEqual({ state: "running", url: "https://claude.example.test/oauth/authorize?client=stub" });
  expect(await pending).toMatchObject({ status: 200, body: { signedIn: true } });
  expect(readFileSync(log, "utf8")).toContain("auth login");
  const status = await page.evaluate(async () => (await (await fetch("/api/agents/claude/sign-in")).json()) as Status);
  expect(status.state).toBe("signed-in");
  const setup = await page.evaluate(async () => (await fetch("/api/setup")).json());
  expect(setup).toMatchObject({ agent: "claude", signIn: { signedIn: true } });

  // Check again: the composer takes a prompt, with no reload.
  await page.getByTestId("composer-recheck").click();
  await expect(noAgent).toHaveCount(0);
  const input = page.getByTestId("composer-input");
  await expect(input).toHaveAttribute("placeholder", /^Describe a change/);
  expect(await page.evaluate(() => (window as unknown as { __noReload?: number }).__noReload)).toBe(1);
  await page.screenshot({ path: info.outputPath("claude-signin-after.png") });

  // A sent prompt: the run starts the agent (the stub, first on PATH), not a sign-in.
  const runs = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.trim() && !l.startsWith("auth ")).length;
  const before = runs();
  await input.fill("make the title red");
  await input.press("Enter");
  await expect.poll(runs, { timeout: 60_000 }).toBeGreaterThan(before);
  // The Claude Agent SDK started it for the prompt (stream-json), not another sign-in.
  expect(
    readFileSync(log, "utf8")
      .split("\n")
      .some((l) => l.includes("--input-format stream-json")),
  ).toBe(true);
});
