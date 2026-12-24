// Home, where Inspa always starts: the project of the folder `inspa` ran in comes first and is one click from its
// canvas; Home is one click back, and a reload stays in the project. An app that stops while starting says why on Home,
// with nothing secret from what it printed, and opens after Try again. A link with ?open= opens that project once.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { makeDemoCopy, removeDir } from "./helpers.js";
import { currentStep, openFolder, startLauncher, type E2eLauncher } from "./launcher-helpers.js";
import { fakeSecret } from "./test-secrets.ts";

const SECRET = fakeSecret("stripe-live", "e2e_do_not_show");
let launcher: E2eLauncher;
let project = "";
let crashing = "";

test.beforeAll(async () => {
  project = realpathSync(makeDemoCopy(".e2e-home-"));
  // It stops for a missing setting until fixed.flag is there.
  crashing = realpathSync(mkdtempSync(join(tmpdir(), "inspa-home-crash-")));
  writeFileSync(join(crashing, "vite.config.js"), "export default {};\n");
  writeFileSync(
    join(crashing, "dev.mjs"),
    `import { existsSync } from "node:fs";
import { createServer } from "node:http";
console.log("API_TOKEN=${SECRET}");
if (!existsSync("fixed.flag")) { console.error("Error: Missing environment variable: STRIPE_SECRET_KEY"); process.exit(1); }
createServer((_req, res) => res.setHeader("content-type", "text/html").end("<!doctype html><h1>Fixed</h1>")).listen(Number(process.argv[process.argv.indexOf("--port") + 1]), "localhost");
`,
  );
  writeFileSync(join(crashing, "package.json"), JSON.stringify({ name: "crashing", private: true, type: "module", scripts: { dev: "node dev.mjs" } }));
  launcher = await startLauncher({ project });
});

test.afterAll(async () => {
  await launcher?.close();
  if (project) await removeDir(project);
  if (crashing) rmSync(crashing, { recursive: true, force: true });
});

const leftHome = (to: URL) => to.origin !== new URL(launcher.url).origin;

test("`inspa` in a project folder starts at Home; the project is one click away, and so is Home", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(launcher.url);
  const first = page.getByTestId("home-project").first();
  await expect(first.getByTitle(project)).toBeVisible();
  await expect(first.getByText("Running")).toHaveCount(0);

  await first.getByTestId("home-original").click();
  await page.waitForURL(leftHome, { timeout: 180_000 });
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });
  const canvas = page.url();
  await page.reload();
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });
  expect(page.url()).toBe(canvas);

  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.waitForURL(launcher.url);
  await expect(first.getByText("Running")).toBeVisible();

  // Closing it stops its canvas and its app; it opens again below.
  const app = async () => ((await (await page.request.get(`${launcher.url}api/launcher/devserver`)).json()) as { servers: { url: string }[] }).servers;
  const [server] = await app();
  expect((await page.request.get(server!.url)).ok()).toBe(true);
  await first.getByTestId("home-close").click();
  await expect(page.getByText(/^Closed /)).toBeVisible({ timeout: 30_000 });
  await expect(first.getByText("Running")).toHaveCount(0);
  expect(await app()).toEqual([]);
  for (const url of [canvas, server!.url]) await expect(page.request.get(url)).rejects.toThrow();

  // Search finds a page of it, which opens on its canvas.
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("invoices");
  await first.getByRole("button", { name: "/invoices", exact: false }).first().click();
  await page.waitForURL(leftHome, { timeout: 180_000 });
  await expect(page.locator('[data-testid="editor-frame"][aria-label$=", /invoices"]').first()).toBeVisible({ timeout: 60_000 });
});

test("an app that stops while starting says why, shows no secret, and opens once it is fixed", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(launcher.url);
  await openFolder(page, crashing);
  await expect(page.getByRole("heading", { name: /stopped while starting/ })).toBeFocused({ timeout: 60_000 });
  await expect(currentStep(page).getByRole("alert")).toContainText("STRIPE_SECRET_KEY");
  await expect(page.getByTestId("devserver-log")).toContainText("Missing environment variable: STRIPE_SECRET_KEY");
  expect(await page.content()).not.toContain(SECRET);

  // Reporting it: the person sees what would be sent, with what the app printed and no secret, and nothing goes before they press.
  const asked: string[] = [];
  await page.context().route(/github\.com/, (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "text/html", headers: { "access-control-allow-origin": "*" }, body: "GitHub" });
  });
  await page.getByTestId("stopped-report").click();
  await expect(page.getByTestId("report-send")).toBeDisabled();
  await page.getByTestId("report-message").fill("It won't open");
  await expect(page.getByTestId("report-text")).toContainText("It won't open");
  await expect(page.getByTestId("report-text")).toContainText("STRIPE_SECRET_KEY");
  await expect(page.getByTestId("report-text")).not.toContainText(SECRET);
  expect(asked).toEqual([]);
  const github = page.context().waitForEvent("page", { timeout: 15_000 });
  await page.getByTestId("report-send").click({ timeout: 10_000 });
  expect((await github).url()).toContain("/issues/new?");
  await (await github).close();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("report")).toHaveCount(0);
  // Only the report closes: the way forward is still there.
  await expect(page.getByTestId("launcher-stopped")).toBeVisible();

  writeFileSync(join(crashing, "fixed.flag"), "");
  await page.getByRole("button", { name: "Try again" }).click();
  await page.waitForURL(leftHome, { timeout: 120_000 });

  // The link form: opens it once, and Home is Home again afterwards.
  await page.goto(`${launcher.url}?open=${encodeURIComponent(crashing)}`);
  await page.waitForURL(leftHome, { timeout: 60_000 });
  await page.goto(launcher.url);
  await expect(page.getByTestId("home-project").first().getByTitle(crashing)).toBeVisible();
  await expect(page.getByTestId("launcher-setup")).toHaveCount(0);
});
