// Dev server control in the desktop launcher (#1480). The launcher runs the project's dev server itself:
//   - a dev script that crashes shows why in plain words on a red card, and what it printed only behind Details
//   - opening a copy of examples/invoices starts its app, then its editor attached to that app (`--url`)
//   - the launcher home shows "Your app is running" with the URL; Details is closed until asked for
//   - the app exiting while the editor is open turns the card red and leaves the editor up; Restart brings the same URL back
//   - Stop leaves nothing listening
// The demo copy's vite config gets one extra route, `/__fixture_exit`, that makes its dev server exit.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, isUp, isWindows, makeDemoCopy, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";
import { fakeSecret } from "./test-secrets.ts";

let launcher: E2eLauncher | undefined;
let url = "";
let project = "";
let crashing = "";
const SECRET = fakeSecret("stripe-live", "e2e_do_not_show");

test.beforeAll(async () => {
  project = realpathSync(makeDemoCopy(".e2e-launcher-dev-"));
  const config = join(project, "vite.config.ts");
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace(
      "invoicesApi()],",
      `invoicesApi(), { name: "fixture-exit", configureServer: (server) => void server.middlewares.use("/__fixture_exit", () => process.exit(1)) }],`,
    ),
  );
  expect(readFileSync(config, "utf8")).toContain("fixture-exit");
  git(project, "commit", "-qam", "fixture exit route", "--no-gpg-sign");

  // A project whose dev script dies at once: no install needed, it never gets as far as Vite.
  crashing = realpathSync(mkdtempSync(join(tmpdir(), "inspa-launcher-crash-")));
  writeFileSync(join(crashing, "vite.config.js"), "export default {};\n");
  writeFileSync(join(crashing, "dev.mjs"), `console.log("API_TOKEN=${SECRET}");\nconsole.error("Error: Missing environment variable: STRIPE_SECRET_KEY");\nprocess.exit(1);\n`);
  writeFileSync(join(crashing, "package.json"), JSON.stringify({ name: "crashing", private: true, type: "module", scripts: { dev: "node dev.mjs" } }));

  launcher = await startLauncher();
  url = launcher.url;
});

test.afterAll(async () => {
  await launcher?.close();
  if (project) await removeDir(project);
  if (crashing) await removeDir(crashing);
});

/**
 * Something answers HTTP at `target`. It asks again until one answer arrives: a single `isUp` gives up
 * after 2 s, and on a loaded machine a healthy server can take longer than that to answer once (#1579).
 * "Nothing answers" checks stay a single `isUp`: a stopped server refuses the connection at once.
 */
async function expectUp(target: string): Promise<void> {
  await expect.poll(() => isUp(target), { message: `${target} should answer`, timeout: 30_000 }).toBe(true);
}

async function openFolder(page: Page, folder: string): Promise<void> {
  const field = page.getByLabel("Folder path");
  await field.fill(folder);
  await field.press("Enter");
}

test("the launcher runs the app: crash reason, Start, Restart on the same URL, Stop, logs behind Details", async ({ page, context }) => {
  test.setTimeout(300_000);
  await page.goto(url);

  // 1. A dev script that crashes: a plain reason on a red card; what it printed stays behind Details.
  await openFolder(page, crashing);
  await expect(page.getByRole("heading", { name: "Starting your app" })).toBeVisible();
  const stepCard = page.getByTestId("launcher-setup").getByTestId("devserver-card");
  await expect(stepCard).toHaveAttribute("data-state", "crashed", { timeout: 60_000 });
  const reason = stepCard.getByRole("alert");
  await expect(reason).toContainText(".env.local");
  await expect(reason).not.toContainText("Error:");
  await expect(stepCard).toContainText("STRIPE_SECRET_KEY"); // what to do names the setting, never a value
  await expect(page.getByTestId("devserver-log")).toHaveCount(0);
  expect(await page.content()).not.toContain(SECRET);
  const details = stepCard.getByRole("button", { name: "Details" });
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await details.click();
  await expect(stepCard.getByTestId("devserver-log")).toContainText("Missing environment variable: STRIPE_SECRET_KEY");
  await expect(stepCard.getByRole("button", { name: "Copy" })).toBeEnabled();
  expect(new URL(page.url()).origin).toBe(new URL(url).origin);
  await page.getByRole("button", { name: "Cancel" }).click();

  // 2. The real demo app: the launcher starts it, then the editor attached to it.
  await openFolder(page, project);
  await expect(page.getByRole("heading", { name: "Starting your app" })).toBeVisible();
  await page.waitForURL((to) => to.origin !== new URL(url).origin, { timeout: 180_000, waitUntil: "commit" });
  const editorUrl = page.url();

  const servers = async () => ((await (await fetch(new URL("/api/launcher/devserver", url))).json()) as { servers: Array<{ path: string; state: string; url: string | null; editorUrl: string | null }> }).servers;
  const mine = async () => (await servers()).find((s) => s.path === project)!;
  const appUrl = (await mine()).url!;
  expect(appUrl).toMatch(/^http:\/\/localhost:\d+\/$/);
  expect(new URL((await mine()).editorUrl!).origin).toBe(new URL(editorUrl).origin);
  if (!isWindows) {
    // The editor was started with `--url <managed url>`: it did not spawn a dev server of its own.
    const ps = spawnSync("ps", ["-axo", "command="], { encoding: "utf8" }).stdout;
    expect(ps.split("\n").some((l) => l.includes("inspa.js") && l.includes(`--url ${appUrl}`))).toBe(true);
  }

  // 3. The launcher's home, in a second window: running, with the URL; Details closed.
  const home = await context.newPage();
  await home.goto(url);
  const card = home.locator(`[data-path="${project}"]`).getByTestId("devserver-card");
  await expect(card.getByTestId("devserver-status")).toHaveText("Your app is running");
  await expect(card.getByTestId("devserver-url")).toHaveText(appUrl);
  await expect(card.getByRole("button", { name: "Details" })).toHaveAttribute("aria-expanded", "false");
  await expect(card.getByTestId("devserver-log")).toHaveCount(0);
  await expectUp(appUrl);

  // 4. The app exits while the editor is open: the card turns red, the editor session stays.
  await fetch(new URL("/__fixture_exit", appUrl)).catch(() => undefined);
  await expect(card).toHaveAttribute("data-state", "crashed", { timeout: 30_000 });
  await expect(card.getByRole("alert")).not.toBeEmpty();
  expect(await isUp(appUrl)).toBe(false);
  await expectUp(editorUrl);
  const health = (await (await fetch(new URL("/api/launcher/health", url))).json()) as { projects: Array<{ editorUrl: string }> };
  expect(health.projects.map((p) => new URL(p.editorUrl).origin)).toContain(new URL(editorUrl).origin);
  expect(page.url()).toBe(editorUrl);

  // 5. Restart: running again, on the same URL. The live log is behind Details.
  await card.getByRole("button", { name: "Restart" }).click();
  await expect(card.getByTestId("devserver-status")).toHaveText("Your app is running", { timeout: 90_000 });
  await expect(card.getByTestId("devserver-url")).toHaveText(appUrl);
  await expectUp(appUrl);
  await expectUp(editorUrl);
  await card.getByRole("button", { name: "Details" }).click();
  await expect(card.getByTestId("devserver-log")).toContainText("vite");

  // 6. Stop: nothing answers on the port any more.
  await card.getByRole("button", { name: "Stop" }).click();
  await expect(card.getByTestId("devserver-status")).toHaveText("Your app is stopped");
  expect(await isUp(appUrl)).toBe(false);
  if (!isWindows) {
    const port = new URL(appUrl).port;
    expect(spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).stdout.trim()).toBe("");
  }
  await home.close();
});
