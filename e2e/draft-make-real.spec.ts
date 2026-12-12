// Playwright project `draft-make-real` (derived from this file, see e2e/projects.mjs): Make it real from the scene
// (#1085; master doc › E16 › DR-9), on the real server with the fake agent. Ledgerly's "New invoice" is drawn as a
// draft (a Free frame with a title, a customer card and Ledgerly Buttons, a note and a pencil mark beside it), saved in
// the draft's canvas document, then made real from the editor's page:
//   1. the screen is written once as inspa/drafts/NewInvoice.tsx, with Ledgerly's own Button and tokens, flex for the
//      Free frames (Tidy), and 0 off-token values;
//   2. the note and the pencil mark never reach the code;
//   3. a second Make it real does not overwrite the code without asking.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

const t = (token: string) => ({ token });
const NEW_INVOICE = {
  version: 1,
  layers: [
    {
      id: "f",
      kind: "frame",
      name: "New invoice",
      parent: null,
      box: { x: 100, y: 100, w: 390, h: 300 },
      layout: { mode: "free" },
      style: { fill: t("--color-surface"), radius: t("--radius-lg") },
    },
    { id: "title", kind: "text", name: "Title", parent: "f", box: { x: 16, y: 16, w: 200, h: 24 }, text: "New invoice", color: t("--color-ink"), bold: true },
    {
      id: "card",
      kind: "frame",
      name: "Customer card",
      parent: "f",
      box: { x: 16, y: 52, w: 358, h: 120 },
      layout: { mode: "free" },
      style: { fill: t("--color-surface-muted"), stroke: t("--color-border"), strokeWidth: 1, radius: t("--radius-md") },
    },
    { id: "due", kind: "text", parent: "card", box: { x: 16, y: 16, w: 120, h: 20 }, text: "Due in 14 days", color: t("--color-ink-muted") },
    {
      id: "add",
      kind: "component",
      parent: "card",
      box: { x: 16, y: 48, w: 140, h: 36 },
      component: "Button",
      from: "src/components/Button.tsx",
      props: { variant: "secondary", children: "Add customer" },
    },
    {
      id: "pay",
      kind: "component",
      name: "Pay button",
      parent: "f",
      box: { x: 16, y: 184, w: 120, h: 40 },
      component: "Button",
      from: "src/components/Button.tsx",
      props: { variant: "primary", children: "Pay" },
    },
    { id: "note", kind: "note", parent: null, box: { x: 520, y: 100, w: 200, h: 80 }, text: "Option B wins: searchable select" },
    {
      id: "sketch",
      kind: "pencil",
      parent: null,
      box: { x: 520, y: 220, w: 40, h: 40 },
      points: [
        [0, 0],
        [40, 40],
      ],
    },
  ],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-draft-make-real-");
  seedWorkspace(app, { schemaVersion: 2, screens: [{ id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
  const started = await startInspa(app, { INSPA_PROJECTS_DIR: dirname(app) });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

/** A JSON call from the editor's own page, as the editor makes it. */
const call = (page: Page, path: string, method: string, body?: unknown) =>
  page.evaluate(
    async ({ path, method, body }) => {
      const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    },
    { path, method, body },
  );

test("Ledgerly's New invoice, drawn, ships as one TSX screen with 0 off-token values and no notes", async ({ page }) => {
  await page.goto(new URL("/", baseUrl).toString());
  expect((await call(page, "/api/draft-scene", "PUT", { scene: NEW_INVOICE })).body).toEqual({ ok: true, where: "folder" });

  const made = await call(page, "/api/draft-scene/make-real", "POST", {});
  expect(made.status).toBe(200);
  expect(made.body).toMatchObject({
    ok: true,
    files: ["inspa/drafts/NewInvoice.tsx"],
    screens: [{ id: "f", component: "NewInvoice", file: "inspa/drafts/NewInvoice.tsx" }],
    offToken: [],
    untidy: [],
  });
  expect([...made.body.left].sort()).toEqual(["note", "sketch"]);

  const code = readFileSync(join(app, "inspa", "drafts", "NewInvoice.tsx"), "utf8");
  expect(code).toContain('import { Button } from "../../src/components/Button";');
  expect(code).toContain("export default function NewInvoice()");
  expect(code).toContain('<Button variant={"primary"} children={"Pay"}');
  expect(code).toContain('gap: "var(--space-');
  expect(code).toContain('background: "var(--color-surface)"');
  expect(code).not.toContain('position: "absolute"');
  expect(code).not.toContain("Option B wins");
  // Drawing never wrote code; Make it real wrote it once, beside the drawing, which is still there.
  expect(existsSync(join(app, "inspa", "canvas.json"))).toBe(true);
});

test("a second Make it real does not overwrite the code without asking", async ({ page }) => {
  await page.goto(new URL("/", baseUrl).toString());
  const again = await call(page, "/api/draft-scene/make-real", "POST", {});
  expect(again.status).toBe(409);
  expect(again.body.error).toMatch(/NewInvoice\.tsx is already code/);
});
