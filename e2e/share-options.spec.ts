// Playwright project `share-options` (derived from this file, see e2e/projects.mjs): Share links show options (#633, FR-17, C06): ×3 options Ready on Invoices → `POST /api/share/snapshot` puts a picture of each option (the option shot endpoint's PNG) in the snapshot pushed to `inspa-pages`, and its viewer shows them; `options: false` leaves them out; starts `inspa` itself
//
// GitHub is a local fake (`INSPA_GITHUB_API`), and the push goes to a local bare repo: `origin` is that bare repo,
// and a stand-in `git` first on inspa's PATH answers `git remote get-url origin` with
// https://github.com/acme/ledgerly.git (git's own `insteadOf` would rewrite that answer too), so the route asks the
// fake GitHub about acme/ledgerly while the push stays local. Nothing reaches GitHub. Options are asked with the fake agent the way option-shot.spec.ts does, against a throwaway copy of
// examples/invoices.
import { type ChildProcess, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { canvasWorkspace } from "./canvas-screens.mjs";
import { expectInApp, killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

const ORIGIN = "https://github.com/acme/ledgerly.git";
let tmp = "";
let remoteDir = "";
let bare = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let github: Server | undefined;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A fake GitHub REST API: a public repo on Free with Pages on for `inspa-pages`. */
function fakeGitHub(): Promise<string> {
  github = createServer((req, res) => {
    const p = req.url ?? "";
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (p === "/api/repos/acme/ledgerly") return send(200, { private: false, owner: { login: "acme", type: "User" } });
    if (p === "/api/repos/acme/ledgerly/pages")
      return send(200, { build_type: "legacy", source: { branch: "inspa-pages", path: "/" }, html_url: "https://acme.github.io/ledgerly/" });
    return send(404, { message: "Not Found" });
  });
  return new Promise((resolve) => github!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(github!.address() as AddressInfo).port}/api`)));
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-share-options-");
  seedWorkspace(tmp, canvasWorkspace(1));
  remoteDir = mkdtempSync(path.join(tmpdir(), "inspa-share-options-remote-"));
  bare = path.join(remoteDir, "ledgerly.git");
  git(remoteDir, "init", "-q", "--bare", bare);
  git(tmp, "remote", "add", "origin", bare);
  const bin = path.join(remoteDir, "bin");
  mkdirSync(bin);
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh\nif [ "$1" = remote ] && [ "$2" = get-url ] && [ "$3" = origin ]; then echo ${ORIGIN}; exit 0; fi\nexec "${realGit}" "$@"\n`,
    { mode: 0o755 },
  );
  const api = await fakeGitHub();
  const started = await startInspa(tmp, { INSPA_GITHUB_API: api, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` });
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  await new Promise<void>((r) => (github ? github.close(() => r()) : r()));
  if (tmp) await removeDir(tmp);
  if (remoteDir) await removeDir(remoteDir);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

const screenEl = (page: Page, id: string) => page.locator(`[data-testid="canvas-screen"][data-screen="${id}"]`);

/** Publish a snapshot from the editor's own page (same origin, so the session guard lets it through). */
const publish = (page: Page, body: Record<string, unknown>) =>
  page.evaluate(async (b) => {
    const res = await fetch("/api/share/snapshot", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }, body);

test("a snapshot taken while options are open shows each option's picture", async ({ page }, info) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const option = (letter: string) => page.locator(`[data-testid="canvas-option"][data-letter="${letter}"]`);

  await test.step("×3 options on Invoices, Ready", async () => {
    await page.goto(inspaUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    await screenEl(page, "s1").locator(".ip-screen-shield").dblclick();
    const app = page.frameLocator('iframe[title="Your app"]');
    const target = app.getByRole("columnheader", { name: "Customer" });
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }), 60_000);
    await expect(async () => {
      await target.click();
      await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await page.getByLabel("Describe the change").fill("Bolder header, give me 3 options");
    await page.getByRole("button", { name: "Create 3" }).click();
    for (const l of ["A", "B", "C"]) await expect(option(l)).toHaveAttribute("data-state", "ready", { timeout: 150_000 });
  });

  const { variants } = (await page.evaluate(async () => (await fetch("/api/variants")).json())) as { variants: { id: string; letter: string }[] };
  expect(variants).toHaveLength(3);

  await test.step("the snapshot carries a picture of each option, and its viewer shows them", async () => {
    const r = await publish(page, {
      title: "Invoices review",
      frames: [{ name: "Invoices", route: "/invoices", width: 800, height: 500 }],
      publicAcknowledged: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ ok: true, options: 3, optionsLeftOut: 0 });
    const id = String(r.body.id);
    const tree = git(bare, "ls-tree", "-r", "--name-only", "inspa-pages").split("\n");
    for (const v of variants) expect(tree).toContain(`s/${id}/options/${v.id}.png`);
    const png = execFileSync("git", ["show", `inspa-pages:s/${id}/options/${variants[0]!.id}.png`], { cwd: bare });
    expect(Array.from(png.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    await info.attach("option-a-in-snapshot.png", { body: png, contentType: "image/png" });
    const viewer = git(bare, "show", `inspa-pages:s/${id}/index.html`);
    expect(viewer).toContain('<h2 id="options">Options</h2>');
    for (const v of variants) expect(viewer).toContain(`<img src="options/${v.id}.png" width="800" height="500"`);
    expect(viewer).toContain("Option A");
    const record = JSON.parse(git(bare, "show", `inspa-pages:s/${id}/snapshot.json`)) as { options: { id: string }[] };
    expect(record.options.map((o) => o.id)).toEqual(variants.map((v) => v.id));
  });

  await test.step("options: false leaves them out", async () => {
    const r = await publish(page, { title: "Invoices only", frames: [{ name: "Invoices", route: "/invoices" }], options: false });
    expect(r.body).toMatchObject({ ok: true });
    expect(r.body.options).toBeUndefined();
    const tree = git(bare, "ls-tree", "-r", "--name-only", "inspa-pages").split("\n");
    expect(tree.some((f) => f.startsWith(`s/${String(r.body.id)}/options/`))).toBe(false);
  });
});
