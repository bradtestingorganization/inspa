// Playwright project `selection-sync` (derived from this file, see e2e/projects.mjs): MCP read selection (#591): .inspa/server.json → click New invoice → GET /api/selection has its data-inspa-src → get_selection resolves it; once the file changes under it, both say the selection is stale (#1586); starts `inspa` itself
//
// E2E for MCP "read selection" (#591), fake agent: `inspa` writes .inspa/server.json →
// click "New invoice" on the canvas → GET /api/selection returns its data-inspa-src (what the
// MCP get_selection tool reads) → the get_selection tool itself resolves it to source.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { tool as getSelection } from "../packages/cli/src/mcp/tools/selection";
import { expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-selection-sync-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("clicking an element shares it: GET /api/selection and get_selection return its source", async ({ page }) => {
  test.setTimeout(120_000);
  const info = JSON.parse(readFileSync(join(tmp, ".inspa", "server.json"), "utf8")) as { url: string; pid: number };
  expect(new URL(info.url).origin).toBe(new URL(inspaUrl).origin);
  expect(info.pid).toBeGreaterThan(0);

  const app = page.frameLocator('iframe[title="Your app"]');
  const button = app.getByRole("button", { name: "New invoice" });
  await page.goto(inspaUrl);
  await expectInApp(page, async () => {
    await expect(button).toBeVisible({ timeout: 30_000 });
  });
  const src = await button.getAttribute("data-inspa-src");
  expect(src).toBeTruthy();
  await expect(async () => {
    await button.click();
    await expect(page.getByTestId("selection-chip")).toContainText("Button", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  await expect
    .poll(async () => ((await (await fetch(new URL("/api/selection", info.url))).json()) as { selection: { src: string } | null }).selection?.src, { timeout: 10_000 })
    .toBe(src);

  const result = await getSelection.run({}, { root: tmp });
  expect(result.isError).toBeFalsy();
  const out = JSON.parse((result.content[0] as { text: string }).text) as { src: string; file: string };
  expect(out.src).toBe(src);
  expect(src!.startsWith(`${out.file}:`)).toBe(true);

  // #1586: the file changes and the preview cannot follow (two lines at the top and a syntax error,
  // so the hot update fails): the old location is other code now, and nobody is told it is the selection.
  const file = join(tmp, out.file);
  writeFileSync(file, `// one\n// two\n${readFileSync(file, "utf8")}\nconst broken = (;\n`);
  const after = (await (await fetch(new URL("/api/selection", info.url))).json()) as { selection: unknown; stale?: { why: string; at: string; file: string } };
  expect(after).toMatchObject({ selection: null, stale: { why: "rev", at: src, file: out.file } });
  const behind = await getSelection.run({}, { root: tmp });
  expect(JSON.parse((behind.content[0] as { text: string }).text)).toMatchObject({ stale: true, previewBehind: true, file: out.file });
});
