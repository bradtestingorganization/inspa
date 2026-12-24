// Open a repo on the launcher's home (#1472), against the real launcher (`inspa desktop`) and a fake GitHub on this
// computer: its device-flow and REST endpoints, and real bare repositories served over http by git's own
// `http-backend` (the fixture of packages/cli/src/launcher/clone.test.ts). Nothing here reaches the network.
//   - Open a repo shows the code with Copy code and Open GitHub, and waits until the code is "entered" on the fake
//   - the list shows what the account can read; a private and an organisation repo look like the others; search narrows it
//   - Cancel in the middle of a download returns to the list and leaves no folder
//   - picking a project from the keyboard downloads it into the projects folder and lands in the set-up steps
//   - the token is in no reply and not in the page, and the code is gone from the page once signed in
//   - with no client id, the screen says GitHub sign-in is not set up and Open a folder is still there
// Each test starts its own launcher (launcher-helpers.ts) with its own config folder and projects folder.
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { DEVICE_CODE, REPOS, startFakeGithub, TOKEN, USER_CODE, type FakeGithub } from "./fake-github.ts";
import { removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

// ---------------------------------------------------------------- the tests

let launcher: E2eLauncher | undefined;
let fake: FakeGithub | undefined;
let scratch = "";

test.afterEach(async () => {
  for (const release of fake?.held ?? []) release();
  await launcher?.close();
  await fake?.close();
  if (scratch) await removeDir(scratch);
  launcher = undefined;
  fake = undefined;
  scratch = "";
});

test("sign in with a code, search, cancel one download, then clone a private repo from the keyboard into the set-up steps", async ({ page, context }) => {
  test.setTimeout(240_000);
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "inspa-open-repo-e2e-")));
  const projects = join(scratch, "Inspa");
  mkdirSync(projects);
  fake = await startFakeGithub(scratch);
  launcher = await startLauncher({ env: { INSPA_GITHUB_CLIENT_ID: "e2e-client-id", INSPA_GITHUB_API: `${fake.url}/api`, INSPA_PROJECTS_DIR: projects } });
  const origin = new URL(launcher.url).origin;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });

  // Every reply of the launcher's routes, to look for the token afterwards.
  const replies: Array<Promise<string>> = [];
  page.on("response", (res) => {
    const to = new URL(res.url());
    if (to.origin === origin && to.pathname.startsWith("/api/")) replies.push(res.text().catch(() => ""));
  });

  await page.goto(launcher.url);
  const screen = page.getByTestId("open-repo");
  await page.getByRole("button", { name: "Clone from GitHub" }).click();

  // Signed out: Sign in to GitHub shows the code, Copy code and Open GitHub, and waits.
  await screen.getByRole("button", { name: "Sign in to GitHub" }).click();
  await expect(screen.getByTestId("open-repo-code")).toHaveText(USER_CODE);
  await expect(screen.getByRole("link", { name: "Open GitHub" })).toHaveAttribute("href", `${fake.url}/login/device`);
  await expect(screen.getByTestId("open-repo-link")).toHaveText(`${fake.url}/login/device`);
  await screen.getByRole("button", { name: "Copy code" }).click();
  await expect(screen.getByText("Copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(USER_CODE);
  await expect(screen.getByTestId("open-repo-waiting")).toContainText("Waiting for you to enter the code");

  // The code is entered on GitHub: the list replaces the code, and the code is nowhere in the page.
  fake.entered = true;
  const options = screen.getByRole("option");
  await expect(options).toHaveCount(REPOS.length, { timeout: 30_000 });
  await expect(screen.getByTestId("open-repo-account")).toContainText("ana");
  await expect(page.locator("body")).not.toContainText(USER_CODE);
  const search = screen.getByRole("combobox", { name: "Search your projects on GitHub" });
  await expect(search).toBeFocused();

  // Most recently pushed first; a private repo and an organisation's repo are rows like any other.
  await expect(options.nth(0)).toContainText("ana/site");
  await expect(options.nth(0)).toContainText("The marketing site");
  const looks = await options.evaluateAll((rows) => rows.map((row) => ({ cls: row.className, text: row.textContent ?? "", children: row.childElementCount })));
  expect(new Set(looks.map((l) => l.cls)).size).toBe(1);
  expect(new Set(looks.filter((l) => !l.text.includes("The marketing site")).map((l) => l.children)).size).toBe(1);
  expect(looks.filter((l) => /\bprivate\b(?!-notes)|organi[sz]ation/i.test(l.text))).toEqual([]);

  // Search narrows the list.
  await search.fill("acme");
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toContainText("acme/handbook");

  // Cancel in the middle of a download: back to the list, and no folder is left.
  await search.fill("slow");
  await expect(options).toHaveCount(1);
  await search.press("Enter");
  await expect(screen.getByRole("heading", { name: "Downloading acme/slow-archive" })).toBeVisible();
  await expect(screen.getByTestId("open-repo-progress")).toBeVisible();
  await expect.poll(() => fake!.held.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect(screen.getByTestId("open-repo-note")).toHaveText("The download was stopped. Nothing was kept.", { timeout: 30_000 });
  await expect(search).toBeFocused();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(existsSync(join(projects, "acme", "slow-archive"))).toBe(false);

  // Pick the private repo from the keyboard: it is downloaded with the sign-in's token, then the set-up steps take over.
  await search.fill("ana");
  await expect(options).toHaveCount(2);
  await search.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(options.nth(1)).toContainText("ana/private-notes");
  await search.press("Enter");
  const dest = join(projects, "ana", "private-notes");
  const setup = page.getByTestId("launcher-setup");
  await expect(setup).toBeVisible({ timeout: 60_000 });
  await expect(setup).toContainText("private-notes");
  await expect(setup.getByRole("alert")).toBeVisible({ timeout: 30_000 });
  expect(existsSync(join(dest, ".git"))).toBe(true);
  expect(existsSync(join(dest, ".env.example"))).toBe(true);

  // Back on the home, the project is marked as on this computer, and picking it again opens it without a download.
  await setup.getByRole("button", { name: "Back to Home" }).click();
  await page.getByRole("button", { name: "Clone from GitHub" }).click();
  await expect(options.filter({ hasText: "ana/private-notes" })).toContainText("On this computer");
  await options.filter({ hasText: "ana/private-notes" }).click();
  await expect(setup.getByRole("alert")).toBeVisible({ timeout: 30_000 });

  // Nothing sensitive reached the page: not the token, not the code GitHub's servers use.
  for (const body of await Promise.all(replies)) {
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain(DEVICE_CODE);
  }
  const html = await page.content();
  expect(html).not.toContain(TOKEN);
  expect(html).not.toContain(USER_CODE);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).toBe("[{},{}]");
});

test("with no GitHub client id, it says sign-in is not set up", async ({ page }) => {
  test.setTimeout(120_000);
  launcher = await startLauncher({ env: { INSPA_GITHUB_CLIENT_ID: undefined } });
  await page.goto(launcher.url);
  await page.getByRole("button", { name: "Clone from GitHub" }).click();
  const screen = page.getByTestId("open-repo");
  await expect(screen.getByTestId("open-repo-unavailable")).toContainText("GitHub sign-in is not set up in this build of Inspa.");
  await expect(screen.getByTestId("open-repo-unavailable")).toContainText("You can still open a project");
  await expect(screen.getByRole("button", { name: "Sign in to GitHub" })).toHaveCount(0);
  await expect(screen.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
