// Playwright project `tokens-generated-source` (derived from this file, see e2e/projects.mjs): token edits land in the
// source, not the build output (TK-4, #1693, master doc › PM-Specs-TK). On #1529's tokens-json fixture
// (src/tokens.css is built from tokens/tokens.json by `npm run tokens`), with the fake agent:
// - a dark-mode edit of color.brand.500 (`POST /api/tokens/value { mode: "dark" }`) changes one line of
//   tokens/tokens.json and the matching line of src/tokens.css, and the live frame shows it without a reload;
// - the fixture's own token build afterwards leaves the new value in place (and the built file unchanged);
// - one Undo reverts both files;
// - a token only in the built file, with no source, is refused with a reason naming the file;
// - `GET /api/tokens/model` says the built definitions are generated from tokens/tokens.json.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, openDesign, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s2", route: "/settings", label: "Settings", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
};
const NEW = "#5c7cfa";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-tokens-generated-", join(product, "e2e", "fixtures", "tokens-json"));
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = await openDesign(started.url);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: designDir(app), stdio: "pipe" }).toString();
const url = (path: string) => new URL(path, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });
const changed = (file: string) =>
  git("diff", "-U0", "--", file)
    .split("\n")
    .filter((l) => /^[+-]\s/.test(l));

async function frameEval<T>(page: Page, fn: () => T): Promise<T> {
  const handle = await page.locator(`[data-frame="s2"] iframe.ed-app`).elementHandle();
  return (await handle!.contentFrame())!.evaluate(fn);
}
const brand = (page: Page) => frameEval(page, () => getComputedStyle(document.documentElement).getPropertyValue("--color-brand-500").trim());

test("a dark-mode edit goes to tokens/tokens.json, the built CSS follows live, the build keeps it, one Undo reverts both", async ({ page, request }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(url("/"));
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(`[data-frame="s2"] iframe.ed-app`)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await frameEval(page, () => {
    document.documentElement.dataset.theme = "dark";
    (window as unknown as { __kept: boolean }).__kept = true;
  });
  expect(await brand(page)).toBe("#748ffc");

  const res = await request.post(url("/api/tokens/value"), { headers: headers(), data: { name: "--color-brand-500", value: NEW, mode: "dark" } });
  expect(res.status(), await res.text()).toBe(200);
  const body = await res.json();
  expect(body).toMatchObject({
    ok: true,
    tokensFile: "tokens/tokens.json",
    files: ["tokens/tokens.json", "src/tokens.css"],
    previous: "#748ffc",
    notice: "Saved to tokens/tokens.json. src/tokens.css is generated; run your token build to regenerate it.",
  });
  expect(typeof body.step).toBe("number");

  // One line in the source, the matching line in the built file, nothing else.
  expect(git("diff", "--numstat").trim().split("\n").sort()).toEqual(["1\t1\tsrc/tokens.css", "1\t1\ttokens/tokens.json"]);
  expect(changed("tokens/tokens.json")).toEqual([
    `-      "500": { "$type": "color", "$value": "#3b5bdb", "$extensions": { "mode": { "dark": "#748ffc" } } },`,
    `+      "500": { "$type": "color", "$value": "#3b5bdb", "$extensions": { "mode": { "dark": "${NEW}" } } },`,
  ]);
  expect(changed("src/tokens.css")).toEqual(["-  --color-brand-500: #748ffc;", `+  --color-brand-500: ${NEW};`]);

  // Live: the frame shows the new value without a reload.
  await expect.poll(() => brand(page), { timeout: 20_000 }).toBe(NEW);
  expect(await frameEval(page, () => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
  await page.screenshot({ path: info.outputPath("tokens-generated-after-edit.png") });

  // The team's token build (`npm run tokens`) afterwards keeps the new value: the built file is already what it writes.
  const diff = git("diff");
  execFileSync(process.execPath, ["build-tokens.mjs"], { cwd: designDir(app) });
  expect(git("diff")).toBe(diff);

  // One Undo takes both files back.
  const undo = await request.post(url("/api/session/undo"), { headers: headers(), data: {} });
  expect(undo.status(), await undo.text()).toBe(200);
  expect(git("diff")).toBe("");
  await expect.poll(() => brand(page), { timeout: 20_000 }).toBe("#748ffc");
});

test("the model marks the built CSS as generated from tokens/tokens.json; a built-only token is refused, naming the file", async ({ request }) => {
  const model = await request.get(url("/api/tokens/model"), { headers: headers() });
  expect(model.status()).toBe(200);
  const t = ((await model.json()) as { tokens: Array<{ name: string; definitions: Array<Record<string, unknown>> }> }).tokens.find(
    (x) => x.name === "--color-brand-500",
  )!;
  expect(t.definitions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ file: "src/tokens.css", mode: "dark", generatedFrom: "tokens/tokens.json", editable: true }),
      expect.objectContaining({ file: "tokens/tokens.json", mode: "dark", editable: true }),
    ]),
  );

  // A token only the built file declares (hand-added to the output, no source): refused, and nothing is written.
  const css = join(designDir(app), "src", "tokens.css");
  writeFileSync(css, readFileSync(css, "utf8").replace("  --radius-card: 0.75rem;\n", "  --radius-card: 0.75rem;\n  --shadow-card: none;\n"));
  git("commit", "-qam", "built-only token");
  const res = await request.post(url("/api/tokens/value"), { headers: headers(), data: { name: "--shadow-card", value: "0 1px 2px #0003" } });
  expect(res.status()).toBe(422);
  const body = await res.json();
  expect(body).toMatchObject({ ok: false, reason: "generated" });
  expect(body.error).toMatch(/--shadow-card is defined only in src\/tokens\.css, which is generated/);
  expect(git("status", "--porcelain")).toBe("");
});
