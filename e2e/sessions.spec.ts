// Playwright project `sessions` (derived from this file, see e2e/projects.mjs): the Sessions view and its status read from the handoff and a mocked `gh` (#1378); starts `inspa` itself
//
// E2E for the Sessions view (#1378), with the fake agent and a **mocked `gh`**: a small script named
// `gh` is put first on PATH for the `inspa` process, so the real GitHub CLI is never run. It "opens"
// PR #12 on `gh pr create` and answers `gh pr view` from a JSON file this spec rewrites to move the PR
// from open to approved to merged. The demo copy pushes to a local bare `origin`.
//
//   edit → Sessions: one Draft card (changes, screen, design check) → Rename → Star a change →
//   Hand off (PR #12) → In review → Approved → another edit → Changed since handoff → Shipped →
//   Fork → Discard (asks once) → the canvas home's "Only screens this session changed" filter.
import { type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, git, isWindows, killTree, makeDemoCopy, menuClick, openPanel, reloadFrame, removeDir, seedWorkspace, startInspa } from "./helpers";

const PR_URL = "https://github.com/acme/invoices/pull/12";

/** The mocked GitHub CLI. Its state (`created`, `state`, `reviewDecision`) is the JSON file in GH_FAKE_STATE. */
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.GH_FAKE_STATE;
const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(file + ".log", args.join(" ") + "\\n");
if (args[0] === "--version") console.log("gh version 2.0.0 (mock)");
else if (args[0] === "auth") console.error("Logged in to github.com (mock)");
else if (args[0] === "repo") console.log("WRITE");
else if (args[0] === "pr" && args[1] === "create") {
  fs.writeFileSync(file, JSON.stringify({ ...read(), created: true }));
  console.log(${JSON.stringify(PR_URL)});
} else if (args[0] === "pr" && args[1] === "view") {
  const s = read();
  if (!s.created) {
    console.error("no pull requests found");
    process.exit(1);
  }
  console.log(JSON.stringify({ number: 12, url: ${JSON.stringify(PR_URL)}, state: s.state, reviewDecision: s.reviewDecision }));
} else {
  console.error("mock gh: unexpected " + args.join(" "));
  process.exit(2);
}
`;

let app = "";
let tools = "";
let stateFile = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

const setPr = (patch: { state?: string; reviewDecision?: string }) =>
  writeFileSync(stateFile, JSON.stringify({ ...(JSON.parse(readFileSync(stateFile, "utf8")) as object), ...patch }));
const ghCalls = () => (existsSync(`${stateFile}.log`) ? readFileSync(`${stateFile}.log`, "utf8").split("\n").filter(Boolean) : []);
const sessionFiles = () => readdirSync(join(app, ".inspa", "sessions")).filter((f) => f.endsWith(".json"));

test.skip(isWindows, "the mocked gh is a shebang script");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-sessions-");
  seedWorkspace(app); // one screen: without a saved layout the canvas lays out every route (#1374)
  tools = mkdtempSync(join(tmpdir(), "inspa-e2e-sessions-"));
  // A local bare `origin`, so the handoff can push its branch.
  git(tools, "init", "-q", "--bare", "origin.git");
  git(app, "remote", "add", "origin", join(tools, "origin.git"));
  git(app, "push", "-q", "origin", "main");
  // The mocked gh, first on PATH for inspa only.
  const bin = join(tools, "bin");
  stateFile = join(tools, "gh-state.json");
  writeFileSync(stateFile, JSON.stringify({ created: false, state: "OPEN", reviewDecision: "" }));
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
  const started = await startInspa(app, { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, GH_FAKE_STATE: stateFile });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  if (tools) await removeDir(tools);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function promptOn(page: Page, target: ReturnType<ReturnType<Page["frameLocator"]>["getByRole"]>, component: string, prompt: string) {
  const chip = page.getByTestId("selection-chip");
  await expect(async () => {
    await target.click();
    await expect(chip).toContainText(`<${component}>`, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.getByLabel("Describe the change").fill(prompt);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.locator('.ip-status[role="status"]')).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(async () => {
    try {
      await expect(target).toHaveAttribute("data-inspa-edit", "a", { timeout: 15_000 });
    } catch (err) {
      await reloadFrame(page);
      throw err;
    }
  }).toPass({ timeout: 60_000 });
}

/** Open the Sessions view from beside the session name; resolves with the dialog once its cards (or the empty note) are in. */
async function openSessions(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Sessions" });
  await page.getByTestId("sessions-open").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("sessions-loading")).toHaveCount(0, { timeout: 30_000 });
  return dialog;
}
async function closeSessions(page: Page) {
  // Esc is ignored while the view is busy (a discard or rename still landing), so press until it closes.
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Sessions" })).toBeHidden({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}

test("Sessions view: a card per session, its status read from the handoff and a mocked gh", async ({ page }) => {
  test.setTimeout(300_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(new URL("/?view=editor", baseUrl).toString());
  await expectInApp(page, () => expect(frame.getByRole("table")).toBeVisible({ timeout: 30_000 }));

  await test.step("before the first edit there are no sessions; the session name still isn't a status control", async () => {
    const dialog = await openSessions(page);
    await expect(dialog.getByTestId("sessions-empty")).toContainText("No sessions yet");
    await closeSessions(page);
    // Focus is back on the button that opened it.
    await expect(page.getByTestId("sessions-open")).toBeFocused();
  });

  await promptOn(page, frame.getByRole("columnheader", { name: "Customer" }), "InvoiceTable", "Bolder header");

  const card = page.getByRole("dialog", { name: "Sessions" }).locator(".ip-session-card");
  await test.step("one Draft card: name, change count, the screen touched and the design check; gh is not asked", async () => {
    await openSessions(page);
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId("session-card-name")).toHaveText("Design session");
    await expect(card.getByTestId("session-on-canvas")).toBeVisible();
    await expect(card.getByTestId("session-status")).toHaveText("Draft");
    await expect(card.getByTestId("session-changes")).toHaveText("1 change");
    await expect(card.getByTestId("session-screens")).toContainText("/invoices");
    // The fake edit writes a raw hex colour: the design check finds it.
    await expect(card.getByTestId("session-check")).toContainText("design check finding");
    await expect(card.getByTestId("session-handoff-line")).toHaveCount(0);
    expect(ghCalls()).toEqual([]);
  });

  await test.step("Rename the session from its card; the breadcrumb follows", async () => {
    await card.getByTestId("session-rename").click();
    await card.getByRole("textbox", { name: "Session name" }).fill("Invoice polish");
    await card.getByRole("button", { name: "Save name" }).click();
    await expect(card.getByTestId("session-card-name")).toHaveText("Invoice polish");
    await closeSessions(page);
    await expect(page.getByTestId("session-name")).toHaveText("Invoice polish");
  });

  await test.step("Star the change with a one-line reason; the card lists it", async () => {
    await openPanel(page, "history");
    await menuClick(page.getByTestId("history-star-toggle-1"), "history-menu-1");
    const form = page.getByTestId("history-star-form-1");
    await form.getByRole("textbox", { name: "Why change 1 matters" }).fill("The header weight we agreed on");
    await form.getByRole("button", { name: "Star change" }).click();
    await expect(page.getByTestId("history-star-1")).toHaveAttribute("title", "Starred: The header weight we agreed on");    await openSessions(page);
    await expect(card.getByTestId("session-stars")).toContainText("Bolder header");
    await expect(card.getByTestId("session-stars")).toContainText("The header weight we agreed on");
    await closeSessions(page);
  });

  await test.step("Hand off: the mocked gh opens PR #12, and the card reads In review with the PR number", async () => {
    await page.getByTestId("topbar-handoff").click();
    const sheet = page.getByTestId("session-handoff");
    await sheet.getByTestId("session-handoff-submit").click();
    await expect(sheet.getByTestId("pr-url")).toHaveAttribute("href", PR_URL, { timeout: 150_000 });
    await sheet.getByRole("button", { name: "Close" }).click();
    expect(git(join(tools, "origin.git"), "branch", "--list", "--format=%(refname:short)", "inspa/*")).toBe("inspa/invoice-polish");

    await openSessions(page);
    await expect(card.getByTestId("session-status")).toHaveText("In review");
    await expect(card.getByTestId("session-pr")).toHaveText("PR #12");
    await expect(card.getByTestId("session-pr")).toHaveAttribute("href", PR_URL);
    await expect(card.getByTestId("session-changed")).toHaveCount(0);
    // One `gh pr view` per read; which fields it asks for is the reader's business (core's status tests).
    expect(ghCalls().at(-1)).toContain(`pr view ${PR_URL} --json `);
    await closeSessions(page);
  });

  await test.step("the PR is approved → Approved, with nothing typed", async () => {
    setPr({ reviewDecision: "APPROVED" });
    await openSessions(page);
    await expect(card.getByTestId("session-status")).toHaveText("Approved");
    await closeSessions(page);
  });

  await test.step("another change after the handoff → Changed since handoff", async () => {
    await promptOn(page, frame.getByRole("heading", { level: 1 }), "PageHeader", "Make the title pop");
    await openSessions(page);
    await expect(card.getByTestId("session-changes")).toHaveText("2 changes");
    await expect(card.getByTestId("session-changed")).toHaveText("Changed since handoff · 1 new change");
    await expect(card.getByTestId("session-status")).toHaveText("Approved");
    await closeSessions(page);
  });

  await test.step("the PR is merged → Shipped", async () => {
    setPr({ state: "MERGED" });
    await openSessions(page);
    await expect(card.getByTestId("session-status")).toHaveText("Shipped");
    await expect(card.getByTestId("session-pr")).toHaveText("PR #12");
  });

  await test.step("Fork: a new Draft session from this one, opened on the canvas; the shipped one is kept", async () => {
    await card.getByTestId("session-fork").click();
    await expect(page.getByRole("dialog", { name: "Sessions" })).toBeHidden();
    await expect(page.getByTestId("session-name")).toContainText("Invoice polish (fork from step 2)");
    await openSessions(page);
    await expect(card).toHaveCount(2);
    const fork = card.filter({ hasText: "fork from step 2" });
    await expect(fork.getByTestId("session-on-canvas")).toBeVisible();
    await expect(fork.getByTestId("session-status")).toHaveText("Draft");
    await expect(card.filter({ hasNotText: "fork from step 2" }).getByTestId("session-status")).toHaveText("Shipped");
    expect(sessionFiles()).toHaveLength(2);  });

  await test.step("Discard asks once, then removes the fork's local data and puts the kept session back on the canvas", async () => {
    const fork = card.filter({ hasText: "fork from step 2" });
    await fork.getByTestId("session-discard").click();
    const ask = fork.getByRole("alertdialog", { name: "Discard this session" });
    await expect(ask).toContainText("Discard “Invoice polish (fork from step 2)”?");
    expect(sessionFiles()).toHaveLength(2);
    await ask.getByRole("button", { name: "Keep session" }).click();
    await expect(ask).toBeHidden();
    expect(sessionFiles()).toHaveLength(2);

    await fork.getByTestId("session-discard").click();    await fork.getByTestId("session-discard-yes").click();
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId("session-card-name")).toHaveText("Invoice polish");
    await expect(card.getByTestId("session-on-canvas")).toBeVisible();
    await expect(card.getByTestId("session-status")).toHaveText("Shipped");
    expect(sessionFiles()).toHaveLength(1);
    // The handoff branch is not local data: it stays.
    expect(git(app, "branch", "--list", "--format=%(refname:short)", "inspa/*")).toBe("inspa/invoice-polish");
    await closeSessions(page);
    await expect(page.getByTestId("session-name")).toHaveText("Invoice polish");
    // Both edits are still in the files.
    expect(readFileSync(join(app, "src/billing/InvoiceTable.tsx"), "utf8")).toContain('data-inspa-edit="a"');
    expect(readFileSync(join(app, "src/layout/PageHeader.tsx"), "utf8")).toContain('data-inspa-edit="a"');
  });

  await test.step("canvas home: the session name opens Sessions, and the filter dims the screens it didn't change", async () => {
    await page.goto(baseUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    const crumb = page.getByTestId("canvas-crumb");
    await expect(crumb).toHaveText(/^Invoice polish/); // then the Draft badge (Ink v8)
    await crumb.click();
    const dialog = page.getByRole("dialog", { name: "Sessions" });
    await expect(dialog.locator(".ip-session-card")).toHaveCount(1, { timeout: 30_000 });
    await closeSessions(page);

    for (const route of ["/invoices", "/settings"]) {
      await menuClick(page.getByRole("combobox", { name: "Page to add" }), "canvas-insert");
      await page.getByRole("option", { name: route, exact: true }).click();
      await menuClick(page.getByRole("button", { name: "+ Screen" }), "canvas-insert");
    }
    const screen = (route: string) => page.locator(`[data-testid="canvas-screen"][data-route="${route}"]`);
    await expect(screen("/settings")).toHaveCount(1);
    await expect(page.locator('[data-testid="canvas-screen"][data-dim]')).toHaveCount(0);
    await page.getByRole("checkbox", { name: "Only screens this session changed" }).check();
    await expect(screen("/invoices")).not.toHaveAttribute("data-dim", "true");
    await expect(screen("/settings")).toHaveAttribute("data-dim", "true");
    // The demo redirects / to /invoices: that screen shows the changed page, so it is not dimmed either.
    await expect(screen("/")).not.toHaveAttribute("data-dim", "true", { timeout: 15_000 });
    await expect(screen("/settings")).toHaveCSS("opacity", "0.35");
    await expect(screen("/invoices")).toHaveCSS("opacity", "1");
    await page.getByRole("checkbox", { name: "Only screens this session changed" }).uncheck();
    await expect(page.locator('[data-testid="canvas-screen"][data-dim]')).toHaveCount(0);
  });

  // Every gh call went to the mock.
  expect(ghCalls().some((c) => c.startsWith("pr create --draft"))).toBe(true);
});
