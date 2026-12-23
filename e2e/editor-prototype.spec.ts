// Playwright project `editor-prototype` (derived from this file, see e2e/projects.mjs): a drawing and a message become a
// prototype on top of the real pages, which stays out of the pull request until Add to app turns it into normal code in
// the right files; Undo brings it back. The React Router fixture with the fake agent, driven from the editor.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const PROJECTS = "src/screens/ProjectsPage.tsx";
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-prototype-", join(product, "e2e", "fixtures", "react-router-app"));
  // Something on the real page for the prototype to start from.
  const source = readFileSync(join(designDir(app), PROJECTS), "utf8");
  writeFileSync(
    join(designDir(app), PROJECTS),
    source.replace("      <h1>Projects</h1>\n", '      <h1>Projects</h1>\n      <button type="button">Invite</button>\n'),
  );
  git(app, "commit", "-q", "-am", "an Invite button", "--no-gpg-sign");
  seedWorkspace(app, { schemaVersion: 2, screens: [{ id: "s1", route: "/projects", label: "Projects", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

test("draw, ask for a prototype, play it, add it to the app, undo", async ({ page }) => {
  test.setTimeout(240_000);
  const t = (id: string) => page.getByTestId(id);
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  const frame = page.locator('[data-frame="s1"]');
  await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });

  // A box on the page goes with the message.
  const box = (await frame.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await t("composer-where").click();
  await page.getByRole("menuitemradio", { name: /prototype/i }).click();
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await page.keyboard.press("r");
  await page.mouse.move(x - 40, y - 30);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 30, { steps: 6 });
  await page.mouse.up();
  await expect(t("composer-drawings")).toContainText("1 drawing");
  await t("composer-input").click();
  await page.keyboard.type("Let people invite a teammate");
  await t("composer-send").click();
  await expect(page.locator('[data-frame^="proto:"]').first()).toBeVisible({ timeout: 90_000 });
  await expect(t("prototype-add").last()).toBeVisible({ timeout: 60_000 });

  // It is in the design, not in the user's folder, and nothing is ready for a pull request.
  const design = designDir(app);
  const drafts = join(design, "inspa", "drafts");
  const slug = readdirSync(drafts).find((d) => existsSync(join(drafts, d, "prototype.json")))!;
  expect(existsSync(join(app, "inspa", "drafts", slug))).toBe(false);
  expect(git(design, "status", "--porcelain", "--", "src")).toBe("");
  await expect(page.getByRole("button", { name: /^Create PR/ })).toBeDisabled();

  // The steps and the link an agent writes: Invite on the real page opens the new screen.
  const before = readFileSync(join(design, PROJECTS), "utf8");
  const file = join(drafts, slug, "prototype.json");
  const doc = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const line = before.split("\n").findIndex((l) => l.includes(">Invite<")) + 1;
  writeFileSync(
    file,
    JSON.stringify({
      ...doc,
      title: "Invite a teammate",
      steps: [
        { id: "list", name: "Projects", route: "/projects" },
        { id: "invite", name: "Write an invite", screen: slug },
      ],
      links: [{ from: "list", to: "invite", src: `${PROJECTS}:${line}`, text: "Invite", when: "click", motion: "fade", ms: 200, feel: "soft" }],
      pretend: [{ what: "Sending the email", why: "No email service found" }],
    }),
  );
  await page.reload();
  await expect(page.locator('[data-frame^="proto:"]')).toHaveCount(2, { timeout: 60_000 });
  await expect(t("prototype-steps").last()).toContainText("Write an invite");

  // Play: a click on the real page goes to the new screen.
  await t("prototype-play").last().click();
  await expect(t("prototype-player-step")).toContainText("1 of 2");
  await t("prototype-spot").click({ timeout: 60_000 });
  await expect(t("prototype-player-step")).toContainText("2 of 2");
  await t("prototype-player-close").click();

  // Add to app says where each part goes, and then puts it there.
  await t("prototype-add").last().click();
  await expect(t("add-to-app-part")).toHaveCount(2);
  await t("add-to-app-go").click();
  await expect(t("prototype-added")).toBeVisible({ timeout: 60_000 });
  const newPage = page.locator('[data-testid="editor-frame"][aria-label$=", /write-an-invite"]');
  await expect(newPage).toHaveCount(1, { timeout: 30_000 });
  const made = join(design, "src/pages/WriteAnInvite.tsx");
  expect(readFileSync(made, "utf8")).toContain("// For a developer: Sending the email");
  expect(readFileSync(join(design, "src/App.tsx"), "utf8")).toContain("write-an-invite");
  // The button became the link: a link round a button is two things to click.
  expect(readFileSync(join(design, PROJECTS), "utf8")).toContain('<Link to="/write-an-invite">Invite</Link>');
  expect(existsSync(join(drafts, slug))).toBe(false);
  expect(git(app, "status", "--porcelain", "--", "src")).toBe("");
  await expect(page.getByRole("button", { name: /^Create PR/ })).toBeEnabled();

  // Undo: the app is as it was, and the prototype is back.
  await t("chat-undo").last().click();
  await expect.poll(() => existsSync(made), { timeout: 30_000 }).toBe(false);
  expect(readFileSync(join(design, PROJECTS), "utf8")).toBe(before);
  expect(existsSync(file)).toBe(true);
  await expect(newPage).toHaveCount(0, { timeout: 15_000 });
  await expect(t("prototype-developer")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Create PR/ })).toBeDisabled({ timeout: 15_000 });
});
