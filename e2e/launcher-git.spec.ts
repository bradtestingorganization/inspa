// The launcher's git step (#1473), against the real launcher (`inspa desktop`) whose only PATH is a folder of fakes:
//   - no git at all: the step says so and links the download page
//   - a git that is too old: the version it found, after Check again
//   - a git that answers the way the Mac's stub does: "Inspa needs Apple's developer tools (about 1 GB)" with Install,
//     which runs `xcode-select --install` (a fake that leaves a mark) only when pressed; the step then finds git by itself
//   - git works now but has no name and email: the step, being on screen, offers two fields with Not now beside them;
//     they are saved in the project's own config, not the user's
//   - a healthy machine: the step is never drawn; nor is it for a missing name and email alone (that never blocks an open)
// The fakes are shell scripts and the stub is a Mac matter, so the spec runs on a Mac only (the CI runner is one).
// The launcher (launcher-helpers.ts) has its own config dir and git config, here with no name and email in it.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

test.skip(process.platform !== "darwin", "fakes the Mac's git stub with shell scripts");

let launcher: E2eLauncher | undefined;
let url = "";
let tmp = "";
let bin = "";
let repo = "";
let realGit = "";
let gitEnv: NodeJS.ProcessEnv = {};

const script = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};

test.beforeAll(async () => {
  realGit = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();
  tmp = mkdtempSync(join(tmpdir(), "inspa-launcher-git-"));
  bin = join(tmp, "bin");
  repo = join(tmp, "shop");
  mkdirSync(bin);
  mkdirSync(repo);
  // The only PATH is the folder of fakes, and git has no name and email.
  launcher = await startLauncher({ env: { PATH: bin }, identity: false });
  url = launcher.url;
  gitEnv = { ...process.env, ...launcher.gitEnv };
  execFileSync(realGit, ["init", "-q", repo], { env: gitEnv });
});

test.afterAll(async () => {
  await launcher?.close();
  if (tmp) await removeDir(tmp);
});

test("the git step shows each problem with its fix, and is skipped on a healthy machine", async ({ page }) => {
  test.setTimeout(120_000);
  const step = page.locator('[data-step="git"]');
  const heading = (name: string | RegExp) => step.getByRole("heading", { name });
  const again = step.getByRole("button", { name: "Check again" });
  const openRepo = async () => {
    const field = page.getByLabel("Folder path");
    await field.fill(repo);
    const checked = page.waitForResponse((r) => r.url().endsWith("/api/launcher/git/check"));
    await field.press("Enter");
    return (await (await checked).json()) as { ok: boolean; problem: { code: string } | null };
  };

  // 1. No git anywhere.
  await page.goto(url);
  expect((await openRepo()).ok).toBe(false);
  await expect(heading("Inspa needs git, and it isn't on this computer")).toBeVisible();
  await expect(step.getByRole("link", { name: "Open the git download page" })).toHaveAttribute("href", "https://git-scm.com/download/mac");
  await expect(step.getByRole("button", { name: "Install" })).toHaveCount(0);

  // 2. Too old.
  script("git", 'echo "git version 2.20.1"');
  await again.click();
  await expect(heading("The git on this computer is too old (2.20.1)")).toBeVisible();
  await expect(step).toContainText("Inspa needs git 2.23 or newer");

  // 3. The Mac's stub: it only asks to install. Checking must not start the installer; Install does.
  script("git", 'echo "xcode-select: note: No developer tools were found, requesting install." >&2\nexit 1');
  script("xcode-select", `if [ "$1" = "--install" ]; then echo asked >> "${join(tmp, "install-asked")}"; exit 0; fi\necho "xcode-select: error: unable to get active developer directory" >&2\nexit 2`);
  await again.click();
  await expect(heading("Inspa needs Apple's developer tools (about 1 GB)")).toBeVisible();
  await expect(heading(/Apple's developer tools/)).toBeFocused();
  expect(existsSync(join(tmp, "install-asked"))).toBe(false);
  await page.keyboard.press("Tab"); // keyboard only: the first control is Install
  await expect(step.getByRole("button", { name: "Install" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(step.getByRole("status")).toContainText("Apple's installer is open");
  expect(readFileSync(join(tmp, "install-asked"), "utf8")).toBe("asked\n");
  // Not done yet: saying so checks at once and stays.
  await step.getByRole("button", { name: "I've finished installing" }).click();
  await expect(step.getByRole("status")).toContainText("aren't there yet");
  // "The installer finishes": git works now. The step notices by itself and goes on to what is still missing.
  script("git", `exec "${realGit}" "$@"`);
  await expect(heading("Git needs your name and email")).toBeVisible({ timeout: 15_000 });

  // 4. No identity: offered while the step is up, with a way past it; saved for this project only.
  await expect(step.getByRole("button", { name: "Not now" })).toBeVisible();
  await step.getByLabel("Your name").fill("Dana Lee");
  await step.getByLabel("Your email").fill("dana");
  await step.getByRole("button", { name: "Save for this project" }).click();
  await expect(step.getByRole("alert")).toContainText("doesn't look like an email address");
  await step.getByLabel("Your email").fill("dana@example.com");
  await page.keyboard.press("Enter");
  await expect(step).toHaveCount(0);
  const local = (key: string) => execFileSync(realGit, ["-C", repo, "config", "--local", "--get", key], { encoding: "utf8", env: gitEnv }).trim();
  expect(local("user.name")).toBe("Dana Lee");
  expect(local("user.email")).toBe("dana@example.com");
  expect(existsSync(launcher!.gitEnv.GIT_CONFIG_GLOBAL)).toBe(false); // the user's own git config was not written

  // 5. Healthy now: the step is never drawn. (The folder is not a React app, so the launcher ends up back at its home.)
  await expect(page.getByLabel("Folder path")).toBeVisible();
  let drawn = false;
  await page.exposeFunction("gitStepDrawn", () => void (drawn = true));
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-step="git"]')) void (window as unknown as { gitStepDrawn(): void }).gitStepDrawn();
    }).observe(document.body, { childList: true, subtree: true });
  });
  expect(await openRepo()).toMatchObject({ ok: true, problem: null });
  await page.waitForTimeout(500);
  await expect(step).toHaveCount(0);
  expect(drawn).toBe(false);

  // 6. Git works but the name and email are gone: reported, and still no step. Opening a project never waits for them.
  for (const key of ["user.name", "user.email"]) execFileSync(realGit, ["-C", repo, "config", "--local", "--unset", key], { env: gitEnv });
  await expect(page.getByLabel("Folder path")).toBeVisible();
  expect(await openRepo()).toMatchObject({ ok: true, problem: { code: "identity" } });
  await page.waitForTimeout(500);
  await expect(step).toHaveCount(0);
  expect(drawn).toBe(false);
  rmSync(join(tmp, "install-asked"));
});
