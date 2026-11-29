// Playwright project `tickets` (derived from this file, see e2e/projects.mjs): a ticket from a selection through the omnibar and `T`, its chip, Copy as Markdown without gh, and a session started from an issue with `#` whose handoff PR says Closes #n, all with a mocked `gh` (#1359); starts `inspa` itself
//
// E2E for Omnibar 3 (#1359, ui-revamp §11.5), with the fake agent and a **mocked `gh`**: a small
// script named `gh` is put first on PATH for the `inspa` process, so the real GitHub CLI is never
// run and no real issue is ever created. It "creates" issue #431 on `gh issue create` (keeping the
// title and body it was given), lists one open issue (#7) on `gh issue list`, and "opens" PR #12 on
// `gh pr create` (keeping the body). Its JSON state file can sign it out.
//
//   select an element → ⌘K → "Create a ticket from this selection…" → the draft (screenshot,
//   component and file:line, screen with viewport, session, title from the omnibar) → Create issue
//   → #431 → the chip on the frame header opens the issue → only the number, title, URL, page and
//   session are stored → `T` opens the draft too → signed out: Create issue is off and Copy as
//   Markdown copies the same content → `#` lists the open issues → Enter starts a session named for
//   #7 → an edit → Hand off → the PR body says "Closes #7".
import { type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, isWindows, killTree, makeDemoCopy, reloadFrame, removeDir, startInspa } from "./helpers";

const ISSUE_URL = "https://github.com/acme/invoices/issues/431";
const OPEN_ISSUE = { number: 7, title: "Empty state for invoices", url: "https://github.com/acme/invoices/issues/7" };
const PR_URL = "https://github.com/acme/invoices/pull/12";

/** The mocked GitHub CLI. Its state is the JSON file in GH_FAKE_STATE; every call is appended to `<state>.log`. */
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.GH_FAKE_STATE;
const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
const save = (patch) => fs.writeFileSync(file, JSON.stringify({ ...read(), ...patch }));
const args = process.argv.slice(2);
fs.appendFileSync(file + ".log", args.join(" ") + "\\n");
const bodyOf = () => fs.readFileSync(args[args.indexOf("--body-file") + 1], "utf8");
if (args[0] === "--version") console.log("gh version 2.0.0 (mock)");
else if (args[0] === "auth") {
  if (read().signedOut) {
    console.error("You are not logged into any GitHub hosts (mock)");
    process.exit(1);
  }
  console.error("Logged in to github.com (mock)");
} else if (args[0] === "repo") console.log("WRITE");
else if (args[0] === "issue" && args[1] === "create") {
  save({ issue: { title: args[args.indexOf("--title") + 1], body: bodyOf() } });
  console.log(${JSON.stringify(ISSUE_URL)});
} else if (args[0] === "issue" && args[1] === "list") console.log(JSON.stringify([${JSON.stringify(OPEN_ISSUE)}]));
else if (args[0] === "pr" && args[1] === "create") {
  save({ pr: { body: bodyOf() } });
  console.log(${JSON.stringify(PR_URL)});
} else if (args[0] === "pr" && args[1] === "view") console.log(JSON.stringify({ number: 12, url: ${JSON.stringify(PR_URL)}, state: "OPEN", reviewDecision: "" }));
else {
  console.error("mock gh: unexpected " + args.join(" "));
  process.exit(2);
}
`;

let app = "";
let tools = "";
let stateFile = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

interface GhState {
  signedOut?: boolean;
  issue?: { title: string; body: string };
  pr?: { body: string };
}
const gh = () => JSON.parse(readFileSync(stateFile, "utf8")) as GhState;
const setGh = (patch: GhState) => writeFileSync(stateFile, JSON.stringify({ ...gh(), ...patch }));
const ghCalls = () => (existsSync(`${stateFile}.log`) ? readFileSync(`${stateFile}.log`, "utf8").split("\n").filter(Boolean) : []);
/** The tickets Inspa remembers for the demo copy (`.inspa/tickets.json`); none until the first one is written. */
const storedTickets = (): Array<Record<string, unknown>> => {
  const file = join(app, ".inspa", "tickets.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { tickets: Array<Record<string, unknown>> }).tickets : [];
};

test.skip(isWindows, "the mocked gh is a shebang script");
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-tickets-");
  tools = mkdtempSync(join(tmpdir(), "inspa-e2e-tickets-"));
  // A local bare `origin`, so the handoff can push its branch.
  git(tools, "init", "-q", "--bare", "origin.git");
  git(app, "remote", "add", "origin", join(tools, "origin.git"));
  git(app, "push", "-q", "origin", "main");
  // The mocked gh, first on PATH for inspa only.
  const bin = join(tools, "bin");
  stateFile = join(tools, "gh-state.json");
  writeFileSync(stateFile, "{}");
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

test("a ticket from a selection: the draft, the issue through gh, the chip, T, and Copy as Markdown without gh", async ({ page, context }) => {
  test.setTimeout(240_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const draft = page.getByTestId("ticket-draft");
  const omnibar = page.getByRole("dialog", { name: "Command palette" });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(new URL("/?view=editor", baseUrl).toString());
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await button.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<Button>", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  // Loading the page and selecting never runs gh.
  expect(ghCalls()).toEqual([]);

  await test.step("⌘K → row 2 opens the draft: screenshot, component and file:line, screen with viewport, title from the omnibar", async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await omnibar.getByRole("combobox").fill("New invoice button is too loud");
    const row = omnibar.getByRole("option").nth(1);
    await expect(row).toContainText("Create a ticket from this selection…");
    await row.click();
    await expect(omnibar).toBeHidden();
    await expect(draft).toBeVisible();
    await expect(draft.getByLabel("Ticket title")).toHaveValue("New invoice button is too loud");
    const facts = draft.getByTestId("ticket-facts");
    await expect(facts).toContainText("<Button>");
    await expect(facts).toContainText(/InvoicesPage\.tsx:\d+/);
    await expect(facts).toContainText("/invoices");
    await expect(facts).toContainText("Design check");
    // The screenshot of the selection, from the screenshot browser the handoff uses.
    await expect(draft.getByTestId("ticket-shot")).toHaveAttribute("data-state", "ready", { timeout: 90_000 });
    await expect(draft.getByTestId("ticket-shot").locator("img")).toBeVisible();
    // gh is signed in: Create issue is on.
    await expect(draft.getByTestId("ticket-create")).toBeEnabled({ timeout: 15_000 });
  });

  await test.step("Create issue files it through gh; the chip on the frame header opens the issue", async () => {
    await draft.getByLabel("Note for the engineer").fill("Seen on the invoices list.");
    await draft.getByTestId("ticket-create").click();
    await expect(draft).toBeHidden({ timeout: 30_000 });
    const chip = page.getByTestId("frame-header").getByTestId("ticket-chip");
    await expect(chip).toHaveText("#431 New invoice button is too loud");
    await expect(chip).toHaveAttribute("href", ISSUE_URL);
    await expect(chip).toHaveAttribute("target", "_blank");
    const issue = gh().issue!;
    expect(issue.title).toBe("New invoice button is too loud");
    expect(issue.body).toContain("Seen on the invoices list.");
    expect(issue.body).toMatch(/\*\*Element:\*\* `<Button>` at `src\/billing\/InvoicesPage\.tsx:\d+`/);
    expect(issue.body).toMatch(/\*\*Screen:\*\* `\/invoices`/);
    expect(issue.body).toContain("## Design check");
    expect(ghCalls().filter((c) => c.startsWith("issue create"))).toHaveLength(1);
  });

  await test.step("Inspa stores only the issue's number, title, URL and page", async () => {
    const stored = JSON.parse(readFileSync(join(app, ".inspa", "tickets.json"), "utf8")) as { tickets: Array<Record<string, unknown>> };
    expect(stored.tickets).toHaveLength(1);
    expect(stored.tickets[0]).toMatchObject({ number: 431, title: "New invoice button is too loud", url: ISSUE_URL, route: "/invoices" });
    expect(Object.keys(stored.tickets[0]!).every((k) => ["number", "title", "url", "route", "session"].includes(k))).toBe(true);
    expect(JSON.stringify(stored)).not.toContain("Seen on the invoices list");
    // Scratch state: the app's own tree is untouched.
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("the chip is still there after a reload", async () => {
    await page.reload();
    await expect(page.getByTestId("frame-header").getByTestId("ticket-chip")).toHaveText("#431 New invoice button is too loud", { timeout: 30_000 });
  });

  await test.step("T opens the draft for the selection; signed out, Create issue is off and Copy as Markdown copies the same content", async () => {
    setGh({ signedOut: true });
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    await expect(async () => {
      await button.click();
      await expect(page.getByTestId("selection-chip")).toContainText("<Button>", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    // Focus is inside the app: the overlay forwards T.
    await page.keyboard.press("t");
    await expect(draft).toBeVisible();
    await expect(draft.getByLabel("Ticket title")).toHaveValue("");
    await expect(draft.getByTestId("ticket-status")).toContainText("gh isn't signed in", { timeout: 15_000 });
    await expect(draft.getByTestId("ticket-create")).toBeDisabled();
    await draft.getByLabel("Ticket title").fill("Button label wraps");
    await draft.getByTestId("ticket-copy").click();
    await expect(draft.getByTestId("ticket-status")).toHaveText("Copied the ticket as Markdown");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(/^# Button label wraps\n/);
    expect(copied).toMatch(/\*\*Element:\*\* `<Button>` at `src\/billing\/InvoicesPage\.tsx:\d+`/);
    expect(copied).toContain("**Screen:** `/invoices`");
    await draft.getByRole("button", { name: "Cancel" }).click();
    await expect(draft).toBeHidden();
    // Nothing more was created.
    expect(ghCalls().filter((c) => c.startsWith("issue create"))).toHaveLength(1);
    setGh({ signedOut: false });
  });
});

test("# lists the open issues; Enter starts a session named for the issue, and its handoff PR says Closes #n", async ({ page }) => {
  test.setTimeout(300_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const header = frame.getByRole("columnheader", { name: "Customer" });
  const omnibar = page.getByRole("dialog", { name: "Command palette" });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(new URL("/?view=editor", baseUrl).toString());
  await expectInApp(page, () => expect(header).toBeVisible({ timeout: 30_000 }));

  await test.step("# lists the open issues: number and title", async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await omnibar.getByRole("combobox").fill("#");
    const issue = omnibar.getByRole("option", { name: /#7 Empty state for invoices/ });
    await expect(issue).toBeVisible({ timeout: 30_000 });
    await expect(omnibar.getByRole("option", { selected: true })).toContainText("#7 Empty state for invoices");
    // Typing after # narrows the list.
    await omnibar.getByRole("combobox").fill("#zzzz");
    await expect(omnibar.getByTestId("omnibar-issues-note")).toHaveText("No open issue matches");
    await omnibar.getByRole("combobox").fill("#empty");
    await expect(omnibar.getByRole("option", { selected: true })).toContainText("#7 Empty state for invoices");
  });

  await test.step("Enter starts a session named for the issue", async () => {
    await page.keyboard.press("Enter");
    await expect(omnibar).toBeHidden();
    await expect(page.getByTestId("session-name")).toHaveText("#7 Empty state for invoices", { timeout: 30_000 });
    // The session is named as soon as it is created; the issue it was started from is recorded by a
    // second request after that (#329), so wait for that write rather than reading the file once.
    await expect.poll(() => storedTickets().at(-1), { timeout: 15_000 }).toMatchObject({ number: 7, title: "Empty state for invoices", started: true });
  });

  await test.step("an edit, then Hand off: the PR body says Closes #7", async () => {
    const chip = page.getByTestId("selection-chip");
    await expect(async () => {
      await header.click();
      await expect(chip).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    await page.getByLabel("Describe the change").fill("Bolder header");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.locator('.ip-status[role="status"]')).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    await expect(async () => {
      try {
        await expect(header).toHaveAttribute("data-inspa-edit", "a", { timeout: 15_000 });
      } catch (err) {
        await reloadFrame(page);
        throw err;
      }
    }).toPass({ timeout: 60_000 });

    await page.getByTestId("topbar-handoff").click();
    const sheet = page.getByTestId("session-handoff");
    await sheet.getByTestId("session-handoff-submit").click();
    await expect(sheet.getByTestId("pr-url")).toHaveAttribute("href", PR_URL, { timeout: 150_000 });
    const body = gh().pr!.body;
    expect(body.split("\n")).toContain("Closes #7");
    expect(body).toContain("**Session:** #7 Empty state for invoices");
    await sheet.getByRole("button", { name: "Close" }).click();
  });

  await test.step("the session's card shows the issue it was started from", async () => {
    await page.getByTestId("sessions-open").click();
    const dialog = page.getByRole("dialog", { name: "Sessions" });
    const card = dialog.locator(".ip-session-card").filter({ hasText: "#7 Empty state for invoices" }).first();
    await expect(card.getByTestId("ticket-chip")).toHaveText("#7 Empty state for invoices", { timeout: 30_000 });
    await expect(card.getByTestId("ticket-chip")).toHaveAttribute("href", OPEN_ISSUE.url);
  });
});
