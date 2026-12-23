// Playwright project `tokens-round-trip` (derived from this file, see e2e/projects.mjs): Tokens round trip (#1505,
// master doc › PF-Features › Tokens) on examples/ledgerly, two live frames in dark mode, with the fake agent:
// - changing one dark-mode colour (`POST /api/tokens/value { mode: "dark" }`) is a one-line diff in src/tokens.css,
//   and every frame that uses the token shows the new colour without a reload;
// - renaming a token rewrites its definition and every usage, and one Undo takes the whole rename back;
// - `GET /api/tokens/model` reads the token back with its value per mode, definitions and usages;
// - a DTCG 2025.10 tokens.json (#1694: colour and dimension objects, inherited $type, $ref) reads into the
//   model as CSS text, and an edit through the API splices only the object's components/hex or value/unit.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, openDesign, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/customers", label: "Customers", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  sections: [],
  flows: [],
};
const FRAMES = ["s1", "s2"];
const DARK = "#1b2433";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-tokens-round-trip-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = await openDesign(started.url);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: designDir(app), stdio: "pipe" }).toString();
const url = (path: string) => new URL(path, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });

/** Opens the editor with both frames loaded and switched to the dark theme. */
async function open(page: Page) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(url("/"));
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  for (const id of FRAMES) {
    await expect(page.locator(`[data-frame="${id}"] iframe.ed-app`)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
    await frameEval(page, id, () => {
      document.documentElement.dataset.theme = "dark";
    });
  }
}

/** Runs `fn` in frame `id`'s document. */
async function frameEval<T>(page: Page, id: string, fn: () => T): Promise<T> {
  const handle = await page.locator(`[data-frame="${id}"] iframe.ed-app`).elementHandle();
  const frame = await handle!.contentFrame();
  return frame!.evaluate(fn);
}

const surface = (page: Page, id: string) => frameEval(page, id, () => getComputedStyle(document.documentElement).getPropertyValue("--color-surface").trim());

test("one dark-mode colour: a one-line diff in tokens.css, and every frame updates live", async ({ page, request }) => {
  test.setTimeout(180_000);
  await open(page);
  for (const id of FRAMES) expect(await surface(page, id)).toBe("#17191e");
  // A marker that is lost if a frame reloads instead of updating in place.
  for (const id of FRAMES) await frameEval(page, id, () => ((window as unknown as { __kept: boolean }).__kept = true));

  const res = await request.post(url("/api/tokens/value"), { headers: headers(), data: { name: "--color-surface", value: DARK, mode: "dark" } });
  expect(res.status(), await res.text()).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, tokensFile: "src/tokens.css", previous: "#17191e", mode: "dark" });

  expect(git("diff", "--numstat").trim()).toBe("1\t1\tsrc/tokens.css");
  const lines = git("diff", "-U0", "--", "src/tokens.css")
    .split("\n")
    .filter((l) => /^[+-]\s/.test(l));
  expect(lines).toEqual(["-  --color-surface: #17191e;", `+  --color-surface: ${DARK};`]);

  for (const id of FRAMES) {
    await expect.poll(() => surface(page, id), { timeout: 20_000 }).toBe(DARK);
    expect(await frameEval(page, id, () => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
  }

  const model = await request.get(url("/api/tokens/model?usages=1"), { headers: headers() });
  expect(model.status()).toBe(200);
  const t = ((await model.json()) as { tokens: Array<Record<string, unknown>> }).tokens.find((x) => x.name === "--color-surface")!;
  expect(t).toMatchObject({ format: "css", file: "src/tokens.css", values: { base: "#ffffff", dark: DARK } });
  expect(t.definitions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ file: "src/tokens.css", mode: "base" }),
      expect.objectContaining({ file: "src/tokens.css", mode: "dark", value: DARK }),
    ]),
  );
  expect((t.usages as unknown[]).length).toBeGreaterThan(0);
});

test("renaming a token rewrites its definition and every usage, and one Undo takes it all back", async ({ request }) => {
  test.setTimeout(120_000);
  const before = git("diff");
  const res = await request.post(url("/api/tokens/rename"), { headers: headers(), data: { from: "--color-surface-muted", to: "--color-surface-subtle" } });
  expect(res.status(), await res.text()).toBe(200);
  const r = (await res.json()) as { ok: boolean; files: string[]; count: number; step?: number };
  expect(r.ok).toBe(true);
  expect(r.files).toEqual(expect.arrayContaining(["src/tokens.css", "src/App.css"]));
  expect(r.files.length).toBeGreaterThan(2);
  // No file under src names the old token any more (git grep exits 1 when nothing matches).
  expect(() => git("grep", "-l", "-e", "--color-surface-muted", "--", "src")).toThrow();
  const undo = await request.post(url("/api/session/undo"), { headers: headers(), data: {} });
  expect(undo.status(), await undo.text()).toBe(200);
  expect(git("diff")).toBe(before);
});

test("a DTCG 2025.10 tokens.json reads into the model and an edit splices only components and hex (#1694)", async ({ request }) => {
  test.setTimeout(60_000);
  const rel = "design/tokens.json";
  const file = path.join(designDir(app), rel);
  mkdirSync(path.dirname(file), { recursive: true });
  const text = [
    "{",
    '  "dtcg": {',
    '    "$type": "color",',
    '    "brand": {',
    '      "$value": { "colorSpace": "srgb", "components": [0.2314, 0.3569, 0.8588], "hex": "#3b5bdb" },',
    '      "$extensions": { "mode": { "dark": { "colorSpace": "srgb", "components": [0.4549, 0.5608, 0.9882], "hex": "#748ffc" } } }',
    "    },",
    '    "link": { "$value": { "$ref": "#/dtcg/brand/$value" } },',
    '    "gap": { "$type": "dimension", "$value": { "value": 1.5, "unit": "rem" } }',
    "  }",
    "}",
    "",
  ].join("\n");
  writeFileSync(file, text);

  const model = await request.get(url("/api/tokens/model"), { headers: headers() });
  expect(model.status()).toBe(200);
  const tokens = ((await model.json()) as { tokens: Array<Record<string, unknown>> }).tokens;
  const byName = (n: string) => tokens.find((x) => x.name === n);
  expect(byName("--dtcg-brand")).toMatchObject({ format: "json", file: rel, values: { base: "#3b5bdb", dark: "#748ffc" } });
  expect(byName("--dtcg-link")).toMatchObject({ values: { base: "{dtcg.brand}" }, resolved: { base: "#3b5bdb" } });
  expect(byName("--dtcg-gap")).toMatchObject({ values: { base: "1.5rem" } });

  const res = await request.post(url("/api/tokens/value"), { headers: headers(), data: { name: "--dtcg-brand", value: "#123456", mode: "dark" } });
  expect(res.status(), await res.text()).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, tokensFile: rel, mode: "dark" });
  const before = text.split("\n");
  const after = readFileSync(file, "utf8").split("\n");
  expect(after.length).toBe(before.length);
  const changed = before.flatMap((l, i) => (l === after[i] ? [] : [[l, after[i]]]));
  expect(changed).toEqual([[before[5], before[5]!.replace("[0.4549, 0.5608, 0.9882]", "[0.0706, 0.2039, 0.3373]").replace('"#748ffc"', '"#123456"')]]);
});
