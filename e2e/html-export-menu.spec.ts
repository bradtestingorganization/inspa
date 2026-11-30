// Playwright project `html-export-menu` (one project per spec, e2e/projects.mjs): Export ▾ on an HTML/CSS project
// (#566 part 4, C07). `runExport` (packages/ui/src/modes/exportMenu.ts) is called with the real `fetch` against a tiny
// HTTP server on a free port whose `POST /api/static/export` is `staticExportResponse` from
// packages/core/dist/html-export (the one call engine's route will make, #381; the inspa server doesn't register it
// yet). Each target the menu offers comes back as a zip that `unzip -t` accepts, saved under the menu's file name.
// Starts no inspa; the server is closed after.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

const ROOT = path.join(import.meta.dirname, "..");
const TEMPLATE = path.join(ROOT, "templates", "html-css");
const EXPORT_JS = path.join(ROOT, "packages", "core", "dist", "html-export", "export.js");
// @inspa/ui has no public entry for its modes (its exports are ./stores and the built app), so the spec loads the
// module by path, the way it loads core's built export (Playwright compiles the TypeScript).
const MENU_TS = path.join(ROOT, "packages", "ui", "src", "modes", "exportMenu.ts");

interface Menu {
  exportMenu: (input: {
    projectKind: "html-css" | "repo";
    targets: readonly string[];
    depth: "draft" | "repo" | "repo+code";
    cloud: boolean;
  }) => { items: { target: string; label: string }[] } | null;
  runExport: (
    target: string,
    fetchImpl: typeof fetch,
    opts: { project?: string; save?: (blob: Blob, filename: string) => void | Promise<void>; base?: string },
  ) => Promise<{ ok: boolean; error?: string }>;
}
let exportMenu: Menu["exportMenu"];
let runExport: Menu["runExport"];
const hasUnzip = spawnSync("unzip", ["-v"], { stdio: "ignore" }).status === 0;

test.skip(!hasUnzip, "needs the system unzip");

let tmp = "";
let server: Server | undefined;
let base = "";
let targets: readonly string[] = [];

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-e2e-export-menu-"));
  const project = path.join(tmp, "juniper-tea");
  cpSync(TEMPLATE, project, { recursive: true });
  const core = (await import(pathToFileURL(EXPORT_JS).href)) as {
    EXPORT_TARGETS: readonly string[];
    staticExportResponse: (root: string, body: unknown) => { status: number; headers: Record<string, string>; body: Buffer | string };
  };
  targets = core.EXPORT_TARGETS;
  ({ exportMenu, runExport } = (await import(pathToFileURL(MENU_TS).href)) as Menu);
  server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/static/export") {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const out = core.staticExportResponse(project, JSON.parse(raw || "{}"));
      res.writeHead(out.status, out.headers).end(out.body);
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("every target the menu offers downloads a zip that unzip -t accepts", async () => {
  const menu = exportMenu({ projectKind: "html-css", targets, depth: "draft", cloud: false });
  expect(menu?.items.map((i) => i.label)).toEqual(expect.arrayContaining(["Zip", "Shopify sections", "Webflow", "Web components"]));
  for (const item of menu!.items) {
    const saved: string[] = [];
    const save = async (blob: Blob, filename: string) => {
      const file = path.join(tmp, filename);
      writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
      saved.push(file);
    };
    const out = await runExport(item.target, fetch, { project: "Juniper Tea", save, base });
    expect(out, item.target).toMatchObject({ ok: true });
    expect(saved).toHaveLength(1);
    const check = spawnSync("unzip", ["-t", saved[0]!], { encoding: "utf8" });
    expect(check.status, check.stdout + check.stderr).toBe(0);
    expect(check.stdout).toContain("No errors detected");
    const list = spawnSync("unzip", ["-Z1", saved[0]!], { encoding: "utf8" }).stdout.split("\n");
    if (item.target === "zip") expect(list).toEqual(expect.arrayContaining(["index.html", "styles/tokens.css"]));
    if (item.target === "shopify") expect(list).toEqual(expect.arrayContaining(["sections/site-header.liquid", "assets/inspa-tokens.css"]));
    if (item.target === "web-components") expect(list).toContain("components/index.js");
    if (item.target === "webflow") expect(list).toEqual(expect.arrayContaining(["css/site.css", "variables.json", "WEBFLOW.md"]));
  }
});

test("an unknown target gets the plain sentence, and nothing is saved", async () => {
  let saved = 0;
  const out = await runExport("not-a-target", fetch, { save: () => void saved++, base });
  expect(out).toEqual({ ok: false, error: "This export isn't available for this project." });
  expect(saved).toBe(0);
});
