// The launcher's env step (#1478): a project whose `.env.example` names keys that no env file sets.
//   - the app is tried first; when it stops for want of a setting, its screen offers to add them
//   - the missing keys are a form: the key, the example's comment, a password field with a Show toggle
//   - Ask an engineer copies the key names, never a value
//   - git does not ignore `.env.local` yet: Save is refused with the exact line to add, and nothing is written
//   - with the line added, Save writes `.env.local` (0600), and importing the file an engineer sent fills the rest
//   - opened again with nothing missing, the step is not shown
//   - Skip for now tries the app again without writing
//   - no value comes back in a reply, appears in a URL, or reaches the launcher's log
// The spec starts the launcher (launcher-helpers.ts) and stops it, with the project it opened, at the end.
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, isWindows, makeDemoCopy, removeDir } from "./helpers.js";
import { openFolder, startLauncher, type E2eLauncher } from "./launcher-helpers.js";
import { fakeSecret } from "./test-secrets.ts";

const PASTED = fakeSecret("stripe-live", "e2e_pasted_9d41f0");
const IMPORTED_URL = "https://api.e2e-imported-7b2c.example/v1";
const IMPORTED_TOKEN = "pk.e2e-imported-token-55aa";
const SECRETS = [PASTED, IMPORTED_URL, IMPORTED_TOKEN, "e2e-imported-7b2c", "e2e-imported-token-55aa"];
const EXAMPLE = "# The key the payments page uses\nVITE_STRIPE_KEY=\n\n# Where the API lives\nVITE_API_URL=\nVITE_MAP_TOKEN=\n";

// One launcher and one copy of the demo for both tests.
test.describe.configure({ mode: "serial" });

let launcher: E2eLauncher | undefined;
let url = "";
let project = "";

test.beforeAll(async () => {
  project = makeDemoCopy(".e2e-launcher-env-"); // a dot name: not matched by the `examples/*` npm workspace glob
  writeFileSync(join(project, ".env.example"), EXAMPLE);
  // An app that will not start without its first setting.
  const pkg = join(project, "package.json");
  writeFileSync(pkg, readFileSync(pkg, "utf8").replace('"dev": "vite"', '"dev": "node needs-setting.mjs && vite"'));
  writeFileSync(
    join(project, "needs-setting.mjs"),
    'import { existsSync } from "node:fs";\nif (!existsSync(".env.local")) {\n  console.error("Error: Missing required environment variable: VITE_STRIPE_KEY");\n  process.exit(1);\n}\n',
  );
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "name the env keys", "--no-gpg-sign");

  // Its own config folder and git config (launcher-helpers.ts): nothing is shared with the person's real ones or with another launcher spec.
  launcher = await startLauncher();
  url = launcher.url;
});

test.afterAll(async () => {
  await launcher?.close();
  if (project) await removeDir(project);
});

/** Every request the page makes to the launcher and every reply it gets, to search for values afterwards. */
function record(page: Page) {
  const urls: string[] = [];
  const replies: Array<{ route: string; body: string }> = [];
  page.on("request", (req) => urls.push(req.url()));
  page.on("response", (res) => {
    const to = new URL(res.url());
    if (to.origin !== new URL(url).origin || !to.pathname.startsWith("/api/")) return;
    void res.text().then(
      (body) => replies.push({ route: to.pathname, body }),
      () => {},
    );
  });
  return { urls, replies };
}

async function open(page: Page, folder: string) {
  await page.goto(url);
  await openFolder(page, folder);
}

const envFile = () => join(project, ".env.local");

test("Skip for now tries the app again without writing anything", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, project);
  // The app is tried first. It stops for want of a setting, and that is when they are asked for.
  await page.getByTestId("devserver-settings").click({ timeout: 60_000 });
  const step = page.getByTestId("launcher-env");
  await expect(step.getByRole("button", { name: "Skip for now" })).toBeInViewport();
  await step.getByRole("button", { name: "Skip for now" }).click();
  await expect(page.getByTestId("devserver-settings")).toBeVisible({ timeout: 60_000 });
  await expect(step).toHaveCount(0);
  expect(existsSync(envFile())).toBe(false);
});

test("missing keys are pasted or imported into .env.local, and no value comes back or is logged", async ({ page }) => {
  test.setTimeout(240_000);
  // The page's clipboard writes are kept in the page, not sent to the system clipboard: every spec and every
  // other job on the machine shares that one, so reading it back is a race.
  await page.addInitScript(() => {
    const copied: string[] = [];
    (window as unknown as { __copied: string[] }).__copied = copied;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
  });
  const seen = record(page);
  await open(page, project);

  await page.getByTestId("devserver-settings").click({ timeout: 60_000 });

  // The missing keys, each with the example's comment and a password field.
  await expect(page.locator('[data-step="env"][aria-current]')).toBeVisible();
  const step = page.getByTestId("launcher-env");
  for (const key of ["VITE_STRIPE_KEY", "VITE_API_URL", "VITE_MAP_TOKEN"]) {
    await expect(step.getByLabel(key, { exact: true })).toHaveAttribute("type", "password");
  }
  await expect(step.getByText("The key the payments page uses")).toBeVisible();
  await expect(step.getByText("Where the API lives")).toBeVisible();
  for (const name of ["Save", "Import a file", "Ask an engineer", "Skip for now"]) await expect(step.getByRole("button", { name })).toBeVisible();

  // Paste a value: hidden until Show is pressed.
  const stripe = step.getByLabel("VITE_STRIPE_KEY", { exact: true });
  await stripe.fill(PASTED);
  const show = step.getByRole("button", { name: "Show VITE_STRIPE_KEY" });
  await show.click();
  await expect(stripe).toHaveAttribute("type", "text");
  await show.click();
  await expect(stripe).toHaveAttribute("type", "password");

  // Ask an engineer: the key names are on the clipboard, the typed value is not.
  await step.getByRole("button", { name: "Ask an engineer" }).click();
  await expect(step.getByTestId("launcher-env-note")).toContainText("Copied a message");
  const copied = (await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).join("\n");
  for (const key of ["VITE_STRIPE_KEY", "VITE_API_URL", "VITE_MAP_TOKEN"]) expect(copied).toContain(key);
  expect(copied).not.toContain(PASTED);

  // git would pick the file up: a plain refusal with the line to add. Nothing written, .gitignore untouched.
  const ignoreBefore = readFileSync(join(project, ".gitignore"), "utf8");
  await step.getByRole("button", { name: "Save" }).click();
  const refusal = step.getByTestId("launcher-env-refusal");
  await expect(refusal).toContainText(".env.local is not ignored by git");
  await expect(refusal).toContainText("Nothing was written");
  await expect(refusal.locator("code")).toHaveText(".env.local");
  await expect(step.getByRole("button", { name: /gitignore/i })).toHaveCount(0);
  expect(existsSync(envFile())).toBe(false);
  expect(readFileSync(join(project, ".gitignore"), "utf8")).toBe(ignoreBefore);
  expect(git(project, "status", "--porcelain")).toBe("");
  await expect(stripe).toHaveValue(PASTED); // still there to save again

  // The person (or their engineer) adds the line; Save now writes the file.
  appendFileSync(join(project, ".gitignore"), ".env.local\n");
  await step.getByRole("button", { name: "Save" }).click();
  await expect(step.getByTestId("launcher-env-note")).toHaveText("Saved 1 value to .env.local. 2 values are still missing.");
  await expect(refusal).toHaveCount(0);
  await expect(stripe).toHaveCount(0);
  expect(readFileSync(envFile(), "utf8")).toContain(`VITE_STRIPE_KEY=${PASTED}`);
  if (!isWindows) expect(statSync(envFile()).mode & 0o777).toBe(0o600);
  expect(await page.content()).not.toContain(PASTED);

  // Import the file an engineer sent: it fills the rest, the step is done, and the project opens.
  await step.getByTestId("launcher-env-file").setInputFiles({
    name: "shop.env",
    mimeType: "text/plain",
    buffer: Buffer.from(`# from Sam\nVITE_API_URL=${IMPORTED_URL}\nVITE_MAP_TOKEN="${IMPORTED_TOKEN}"\nVITE_STRIPE_KEY=sk_other_should_not_replace\n`),
  });
  // (What comes next is another step's business: only that this one is gone, and that the editor is reached.)
  await expect(step).toHaveCount(0);
  await expect(page.locator('[data-step="env"]')).toHaveCount(0);
  const written = readFileSync(envFile(), "utf8");
  expect(written).toContain(`VITE_API_URL=${IMPORTED_URL}`);
  expect(written).toContain(IMPORTED_TOKEN);
  expect(written).toContain(`VITE_STRIPE_KEY=${PASTED}`); // an existing value is never replaced
  expect(written).not.toContain("sk_other_should_not_replace");

  const alert = page.getByRole("alert");
  await Promise.race([
    page.waitForURL((to) => to.origin !== new URL(url).origin, { timeout: 150_000, waitUntil: "commit" }),
    alert.waitFor({ timeout: 150_000 }).then(
      async () => Promise.reject(new Error(`The launcher could not open ${project}: ${await alert.textContent()}`)),
      () => new Promise<never>(() => {}),
    ),
  ]);

  // Nothing is missing now: opening the folder again never shows the step.
  let stepShown = false;
  await page.exposeFunction("__envStepShown", () => (stepShown = true));
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-step="env"]')) void (window as unknown as { __envStepShown(): void }).__envStepShown();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto(url);
  // Asked from the launcher's own page, as the step asks (a reply read while the page navigates away can be lost).
  const again = await page.evaluate(async (path) => {
    const res = await fetch("/api/launcher/env/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) });
    return (await res.json()) as { status: string; missing: string[] };
  }, project);
  expect(again).toMatchObject({ status: "ready", missing: [] });
  await openFolder(page, project);
  await page.waitForURL((to) => to.origin !== new URL(url).origin, { timeout: 150_000, waitUntil: "commit" });
  expect(stepShown).toBe(false);

  // No value in any reply, any URL, or anything the launcher and the project printed.
  for (const route of ["/api/launcher/env/status", "/api/launcher/env/save", "/api/launcher/env/import"]) {
    await expect.poll(() => seen.replies.some((r) => r.route === route), `the reply of ${route} was read`).toBe(true);
  }
  for (const secret of [...SECRETS, "sk_other_should_not_replace"]) {
    for (const reply of seen.replies) expect(reply.body, `${reply.route} echoed a value`).not.toContain(secret);
    for (const requested of seen.urls) expect(decodeURIComponent(requested), "a value in a URL").not.toContain(secret);
    expect(launcher!.output(), "a value in the launcher's log").not.toContain(secret);
  }
});
