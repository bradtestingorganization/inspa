// Playwright project `instance-style-edit` (derived from this file, see e2e/projects.mjs): a style edit on a component
// instance (#995; master doc › E06 OV-7, E09 IN-4 "This one"). In Ledgerly, the header's New invoice <Button> builds its
// className at run time (`["btn", `btn--${variant}`, className].join(" ")`):
// - `POST /api/style-edit` with the instance's call site (`usage`) sizes that button alone: a class on its <Button> in
//   InvoicesPage.tsx and a rule of its own in Button.css, one History step; `.btn` and Button.tsx stay byte for byte;
// - a second edit changes the rule the first one wrote;
// - without `usage` it is still refused `no-class` (the agent takes it), and padding, which `.btn` sets for every
//   button, is refused rather than raced against `.btn`.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const BUTTON = "src/components/Button.tsx:10:10";
const NEW_INVOICE = "src/billing/InvoicesPage.tsx:33:13";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-instance-style-edit-");
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const url = (path: string) => new URL(path, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });
const read = (file: string) => readFileSync(join(designDir(app), file), "utf8");

test("sizing the New invoice button writes a rule for that button alone", async ({ request }) => {
  test.setTimeout(120_000);
  const buttonTsx = read("src/components/Button.tsx");
  const buttonCss = read("src/components/Button.css");
  const page = read("src/billing/InvoicesPage.tsx");
  const width = (value: string, from: string) => [{ prop: "width", value, from }];

  // No call site: as before, the className isn't a plain string, and the agent takes it.
  const bare = await request.post(url("/api/style-edit"), { headers: headers(), data: { src: BUTTON, changes: width("156px", "116px"), route: "/invoices" } });
  expect(bare.status()).toBe(422);
  expect(await bare.json()).toMatchObject({ ok: false, reason: "no-class", agent: true });

  // .btn sets padding for every button: not raced against it.
  const padding = await request.post(url("/api/style-edit"), {
    headers: headers(),
    data: { src: BUTTON, usage: NEW_INVOICE, changes: [{ prop: "padding", value: "12px", from: "8px 16px" }] },
  });
  expect(padding.status()).toBe(422);
  expect(await padding.json()).toMatchObject({ reason: "no-rule", agent: true });
  expect(read("src/billing/InvoicesPage.tsx")).toBe(page);

  const res = await request.post(url("/api/style-edit"), {
    headers: headers(),
    data: { src: BUTTON, usage: NEW_INVOICE, changes: width("156px", "116px"), route: "/invoices" },
  });
  expect(res.status(), await res.text()).toBe(200);
  const body = (await res.json()) as { ok: boolean; files: string[]; changes: unknown[]; message: string; step?: number };
  expect(body.ok).toBe(true);
  expect(body.files).toEqual(["src/billing/InvoicesPage.tsx", "src/components/Button.css"]);
  expect(body.changes).toEqual([{ prop: "width", file: "src/components/Button.css", selector: ".button-new-invoice", before: null, after: "156px" }]);
  expect(typeof body.step).toBe("number");
  expect(read("src/billing/InvoicesPage.tsx")).toBe(
    page.replace("<Button>New invoice</Button>\n          </>", '<Button className="button-new-invoice">New invoice</Button>\n          </>'),
  );
  expect(read("src/components/Button.css")).toBe(`${buttonCss.replace(/\s*$/, "")}\n\n.button-new-invoice {\n  width: 156px;\n}\n`);
  expect(read("src/components/Button.tsx")).toBe(buttonTsx);

  // The next drag changes the rule the first one wrote.
  const again = await request.post(url("/api/style-edit"), { headers: headers(), data: { src: BUTTON, usage: NEW_INVOICE, changes: width("180px", "156px") } });
  expect(again.status(), await again.text()).toBe(200);
  expect(((await again.json()) as { changes: unknown[] }).changes).toEqual([
    { prop: "width", file: "src/components/Button.css", selector: ".button-new-invoice", before: "156px", after: "180px" },
  ]);
  expect(read("src/components/Button.css")).toContain(".button-new-invoice {\n  width: 180px;\n}\n");
  expect(read("src/components/Button.css").startsWith(buttonCss.replace(/\s*$/, ""))).toBe(true);
});
