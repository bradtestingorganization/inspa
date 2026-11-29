// Playwright project `blank-draft-code` (derived from this file, see e2e/projects.mjs): gate test 5 (P0-7, #230): 6 library components dragged into an empty draft become on-system flex/grid code in inspa/drafts/<name>/A.tsx with 0 off-token values, and the draft's frame shows the 6; starts `inspa` itself
//
// E2E for the drafts side of blank-canvas drafts (#230), on the invoices example (Ledgerly), with the fake agent:
//   - Insert → + Blank draft, then six shared components dragged from the outline's System list into it (the editor's
//     canvas, #236);
//   - the arrangement the canvas saved goes to the local server's blank-draft routes (#227) exactly as the real draft
//     codegen sends it (`httpDraftCodegen`, packages/ui/src/modes/draftCodegen.ts, whose unit test pins the requests);
//   - `inspa/drafts/blank-draft/A.tsx` imports all six, lays them out with flex/grid only (token classes or
//     `var(--space-*)`), and the design check (core's off-system guardrail over the new file) finds nothing;
//   - the draft's frame on the canvas renders the six components.
//
// The canvas still passes the fake codegen to "Make code" until the editor wires this one in (one line in
// Canvas.tsx, commented on the editor ticket), and a spec may not import packages/ui's source (package boundaries),
// so this spec sends the codegen's requests from the canvas page with the canvas's own saved layout.
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkDiff } from "@inspa/core/guardrails";
import { discoverTokens, loadConfig } from "@inspa/core";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-blank-draft-code-");
  seedWorkspace(tmp, { schemaVersion: 2, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

const SIX = ["Button", "Card", "StatusPill", "StateMessage", "DownloadIcon", "HelpIcon"];

/** A blank draft as the canvas saves it (`BlankDraft` in packages/ui/src/blankDraftModel.ts). */
interface BlankDraft {
  draft: string;
  items: Array<{ component: string; import: string; props: Record<string, string | number | boolean>; x: number; y: number; w: number; h: number }>;
}

/** The blank drafts the canvas saved (`.inspa/workspace.json`). */
function savedDrafts(): BlankDraft[] {
  try {
    const doc = JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as { blankDrafts?: BlankDraft[] };
    return doc.blankDrafts ?? [];
  } catch {
    return [];
  }
}

test("gate 5: 6 library components dragged into an empty draft become on-system flex/grid code", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-testid="canvas-screen"] iframe')).toBeVisible({ timeout: 30_000 });

  const draft = page.getByTestId("blank-draft");
  const body = draft.getByTestId("blank-draft-body");
  const items = draft.getByTestId("blank-draft-item");

  await test.step("a new blank draft, and 6 components dragged into it", async () => {
    await menuClick(page.getByTestId("canvas-add-blank-draft"), "canvas-insert");
    await expect(draft).toHaveCount(1);
    await page.getByTestId("outline-system-tab").click();
    let box = (await body.boundingBox())!;
    await expect(async () => {
      await page.waitForTimeout(200);
      const now = (await body.boundingBox())!;
      const still = now.x === box.x && now.y === box.y && now.width === box.width;
      box = now;
      expect(still).toBe(true);
    }).toPass({ timeout: 15_000 });
    for (const [k, name] of SIX.entries()) {
      await page.getByTestId("outline-system").getByRole("searchbox", { name: "Search tokens and components" }).fill(name);
      const row = page.getByTestId("outline-system").locator(`[data-component="${name}"]`).first();
      await expect(row).toBeVisible({ timeout: 30_000 });
      // A loose 3 × 2 arrangement, a little off the grid, as a person drops things.
      const at = { x: Math.round((box.width * (1 + 2 * (k % 3))) / 6) + (k % 2) * 7, y: Math.round((box.height * (k < 3 ? 1 : 3)) / 4) - (k % 3) * 5 };
      await expect(async () => {
        if ((await items.count()) <= k) await row.dragTo(body, { targetPosition: at, timeout: 5_000 });
        await expect(items).toHaveCount(k + 1, { timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
    }
    await expect(draft.getByTestId("blank-draft-meta")).toHaveText("Blank draft · 6 components");
  });

  let saved: BlankDraft | undefined;
  await test.step("the canvas saves the arrangement", async () => {
    await expect.poll(() => savedDrafts()[0]?.items.length ?? 0, { timeout: 20_000 }).toBe(6);
    saved = savedDrafts()[0]!;
    expect(saved.draft).toBe("blank-draft");
  });

  const file = join(tmp, "inspa", "drafts", "blank-draft", "A.tsx");
  await test.step("the draft codegen's requests write inspa/drafts/blank-draft/A.tsx", async () => {
    // `draftLayout`'s reading order (top to bottom, then left to right), and the exact requests `httpDraftCodegen`
    // sends (its unit test pins them), made from the canvas page so they carry the UI's origin.
    const items = [...saved!.items]
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map(({ component, import: from, props, x, y, w, h }) => ({ component, import: from, props, x, y, w, h }));
    const replies = await page.evaluate(
      async ({ draft, items }) => {
        const send = async (method: string, path: string, body: unknown) => {
          const res = await fetch(path, { method, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
          return { status: res.status, body: (await res.json()) as Record<string, unknown> };
        };
        const route = `/api/drafts/${encodeURIComponent(draft)}/arrangement`;
        const first = await send("PUT", route, { items });
        if (first.status !== 404) return [first];
        return [first, await send("POST", "/api/drafts/blank", { name: draft }), await send("PUT", route, { items })];
      },
      { draft: saved!.draft, items },
    );
    // No blank draft on disk yet: the codegen made it under the canvas's name, then wrote the arrangement.
    expect(replies.map((r) => r.status)).toEqual([404, 200, 200]);
    const written = replies[2]!.body;
    expect(written).toMatchObject({ ok: true, name: "blank-draft", file: "inspa/drafts/blank-draft/A.tsx", offToken: [] });
    expect(existsSync(file)).toBe(true);
  });

  await test.step("A.tsx imports all 6, uses only flex/grid with tokens, and the design check finds 0 off-token values", async () => {
    const src = readFileSync(file, "utf8");
    for (const name of SIX) expect(src, `imports ${name}`).toMatch(new RegExp(`import\\s*(?:\\{[^}]*\\b${name}\\b[^}]*\\}|${name}\\b)[^;]*from`));
    for (const name of SIX) expect(src, `renders ${name}`).toContain(`<${name}`);
    // The draft's stylesheet (CSS modules or plain CSS, as the project styles): the layout lives there.
    const dir = join(tmp, "inspa", "drafts", "blank-draft");
    const after: Record<string, string> = { "inspa/drafts/blank-draft/A.tsx": src };
    for (const f of ["A.module.css", "A.css"]) if (existsSync(join(dir, f))) after[`inspa/drafts/blank-draft/${f}`] = readFileSync(join(dir, f), "utf8");
    const all = Object.values(after).join("\n");
    // Laid out, not pinned: flex or grid, no absolute positions or pixel offsets.
    expect(all, all).toMatch(/display\s*:\s*(?:flex|grid)/);
    expect(all, all).not.toMatch(/position\s*:\s*["']?absolute/);
    expect(all, all).not.toMatch(/\b(?:top|left)\s*:\s*["']?-?\d/);
    // Every gap and padding is a token (`var(--space-*)` or a token class), never a raw length.
    expect(all, all).not.toMatch(/\b(?:gap|row-gap|column-gap|padding|margin)\s*:[^;]*\d+(?:\.\d+)?px/);
    const tokens = discoverTokens(tmp, loadConfig(tmp)).tokens;
    const findings = checkDiff({ before: {}, after, tokens });
    expect(findings, JSON.stringify(findings)).toEqual([]);
    // The control: the same check over the same files with one raw value added does find it, so the 0 above is real.
    const sheet = Object.keys(after).find((f) => f.endsWith(".css"));
    const spoiled = sheet
      ? { ...after, [sheet]: `${after[sheet]}\n.spoiled { gap: 13px; color: #123456; }\n` }
      : { ...after, "inspa/drafts/blank-draft/A.tsx": src.replace("<div className", '<div style={{ gap: "13px", color: "#123456" }} className') };
    expect(checkDiff({ before: {}, after: spoiled, tokens }).length).toBeGreaterThan(0);
  });

  await test.step("the draft's frame shows the 6 components", async () => {
    const route = "/__inspa/proto/blank-draft";
    const app = new URL((await page.locator('[data-testid="canvas-screen"] iframe').first().getAttribute("src")) ?? "/", inspaUrl);
    const view = await page.context().newPage();
    await view.goto(new URL(route, app).toString());
    await expect(view.locator("button.btn").first()).toBeVisible({ timeout: 30_000 });
    await expect(view.locator("section.card").first()).toBeVisible();
    await expect(view.getByText("Paid").first()).toBeVisible();
    await expect(view.getByText("Title").first()).toBeVisible();
    expect(await view.locator("svg").count()).toBeGreaterThanOrEqual(2);
    await view.close();
  });
});
