// Playwright project `full-loop` (derived from this file, see e2e/projects.mjs): the whole M1 loop (#11): prompt → 3 variants → pick → handoff, `gh` stubbed
//   (INSPA_E2E_VIDEO=1 records a video of it: `npm run e2e:record`)
//
// The whole Milestone 1 designer loop in one run (#11), with the fake agent and a mocked `gh`:
// open the demo via `inspa` → hover InvoiceTable (label) → select → prompt → file changed on disk →
// preview hot-reloaded → Undo → "give me 3 options" → 3 live variant previews on the board →
// pick one (#335) → back in the app with it applied, nothing pushed, every option's dev server, worktree
// and branch gone → Hand off → the session branch is pushed and a draft PR is "opened" with the pick's note.
//
// The demo copy is its own git repo with a local bare `origin`, and a `gh` stub on PATH records the
// `gh pr create` call, so nothing touches the network or real GitHub.
// `npm run e2e:record` runs this spec with video on and writes docs/media/full-loop.gif (README).
import { type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, isUp, isWindows, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

const PR_URL = "https://github.test/acme/invoices/pull/42";
// `origin` reads as this GitHub URL (so the PR body links the screenshots like on a real repo), but
// `pushInsteadOf` sends every push to a local bare repo: nothing leaves the machine.
const ORIGIN = "https://github.com/acme/invoices.git";

let app = ""; // the demo copy (examples/.e2e-full-loop-*)
let side = ""; // OS temp dir: bare remote, gh stub, gh call log
let remote = "";
let ghLog = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

/**
 * A `gh` stand-in: `--version`, `auth status` and `repo view` (write access) work for the handoff's
 * preflight (#192); `pr create` logs its args + body and prints a PR URL.
 */
function writeGhStub(binDir: string, logFile: string): void {
  const js = join(binDir, "gh-stub.mjs");
  writeFileSync(
    js,
    `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("gh version 0.0.0-e2e (stub)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") { console.log("Logged in (stub)"); process.exit(0); }
if (args[0] === "repo" && args[1] === "view") { console.log("WRITE"); process.exit(0); }
if (args[0] === "pr" && args[1] === "create") {
  const i = args.indexOf("--body-file");
  const body = i >= 0 ? readFileSync(args[i + 1], "utf8") : "";
  appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, body }) + "\\n");
  console.log(${JSON.stringify(PR_URL)});
  process.exit(0);
}
console.error("gh stub: unsupported " + args.join(" "));
process.exit(1);
`,
  );
  const sh = join(binDir, "gh");
  writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  chmodSync(sh, 0o755);
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-full-loop-");
  side = mkdtempSync(join(tmpdir(), "inspa-e2e-full-loop-"));
  remote = join(side, "origin.git");
  git(side, "init", "-q", "--bare", remote);
  git(app, "remote", "add", "origin", ORIGIN);
  git(app, "config", `url.${remote}.pushInsteadOf`, ORIGIN);
  git(app, "push", "-q", "origin", "main");
  ghLog = join(side, "gh-calls.jsonl");
  writeGhStub(side, ghLog);
  const started = await startInspa(app, { PATH: `${side}${delimiter}${process.env.PATH ?? ""}` }, { screenshots: true });
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  if (side) await removeDir(side);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
  expect(side && existsSync(side), `temp dir ${side} should be removed`).toBeFalsy();
});

test("full loop: hover → select → prompt → hot reload → 3 options → pick → back in the app → Hand off → draft PR", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const file = join(app, "src", "billing", "InvoiceTable.tsx");
  const before = readFileSync(file, "utf8");
  const thLine = before.split(/\r?\n/).findIndex((l) => l.includes('<th scope="col">Customer</th>')) + 1;
  expect(thLine).toBeGreaterThan(0);
  const where = `src/billing/InvoiceTable.tsx:${thLine}`;
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  const chip = page.getByTestId("selection-chip");

  await test.step("open the demo via inspa", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(frame.getByRole("table")).toBeVisible({ timeout: 30_000 }));
    await expect(page.getByTestId("app-url")).toHaveText(/^https?:\/\//, { timeout: 30_000 });
  });

  await test.step("hover InvoiceTable: dashed outline + label", async () => {
    const hoverLabel = frame.locator('[data-inspa-overlay="label"]').first();
    await expect(async () => {
      await target.hover();
      await expect(hoverLabel).toHaveText(`<InvoiceTable> ${where}`, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(frame.locator('[data-inspa-overlay="hover"]')).toBeVisible();
  });

  await test.step("click selects", async () => {
    await target.click();
    await expect(chip).toContainText(`<InvoiceTable> ${where}`);
  });

  await test.step("prompt → fake agent edits the file → preview hot-reloads", async () => {
    await frame.locator("html").evaluate(() => ((window as unknown as { __e2eNoReload: boolean }).__e2eNoReload = true));
    await page.getByLabel("Describe the change").fill("Make the Customer header stand out");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    // .ip-status, not any role=status: the text/plan notes are status regions too (#294).
    await expect(page.locator('.ip-status[role="status"]')).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    expect(readFileSync(file, "utf8")).toContain('data-inspa-edit="a"');
    await expectInApp(page, () => expect(target).toHaveAttribute("data-inspa-edit", "a", { timeout: 20_000 }));
    expect(
      await frame.locator("html").evaluate(() => (window as unknown as { __e2eNoReload?: boolean }).__e2eNoReload),
    ).toBe(true);
  });

  await test.step("Undo puts the file back (so the variants and the 'before' shot start clean)", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expectInApp(page, () => expect(target).not.toHaveAttribute("data-inspa-edit", /.*/, { timeout: 20_000 }));
    expect(readFileSync(file, "utf8")).toBe(before);
    await expect(chip).toContainText("<InvoiceTable>");
  });

  const slug = "bolder-header";
  const letters = ["a", "b", "c"];
  const variantUrls: Record<string, string> = {};
  const board = page.getByTestId("board-view");

  await test.step('"give me 3 options" → 3 live variant previews on the board', async () => {
    await page.getByLabel("Describe the change").fill("Bolder header, give me 3 options");
    await page.getByRole("button", { name: "Create 3" }).click();
    await expect(page.getByTestId("pending-a")).toContainText(`A · inspa/${slug}-a`);
    for (const l of letters) await expect(board.getByTestId(`variant-${slug}-${l}`)).toBeVisible({ timeout: 150_000 });
    for (const l of letters) {
      const L = l.toUpperCase();
      const sel = `iframe[title="Variant ${L} preview"]`;
      const tile = page.frameLocator(sel);
      await expectInApp(
        page,
        () => expect(tile.getByRole("columnheader", { name: "Customer" })).toHaveAttribute("data-inspa-edit", l, { timeout: 30_000 }),
        90_000,
        sel,
      );
      // #168: the tile's overlay outlines (and scrolls to) what the option changed: the <th> opening tag.
      await expect(tile.locator('[data-inspa-overlay="edit"]').first()).toBeVisible({ timeout: 30_000 });
      await expect(tile.locator('[data-inspa-overlay="edit-badge"]').first()).toHaveText("1");
      variantUrls[l] = (await page.locator(`iframe[title="Variant ${L} preview"]`).getAttribute("src"))!;
      expect(variantUrls[l]).toMatch(/^https?:\/\//);
    }
    expect(new Set(Object.values(variantUrls)).size, "one dev server per variant").toBe(3);
    // #188: each tile names its planned direction (the FakeAgent's deterministic plan), lists the
    // planned changes, and shows the real before → after on the selected <th>, read from its preview.
    const names = { a: "Warm", b: "Cool", c: "Fresh" } as const;
    const after = { a: "rgb(253, 230, 138)", b: "rgb(191, 219, 254)", c: "rgb(187, 247, 208)" } as const;
    for (const l of letters as (keyof typeof names)[]) {
      await expect(board.getByTestId(`direction-${slug}-${l}`)).toHaveText(names[l]);
      await expect(board.getByTestId(`plan-${slug}-${l}`)).toContainText(`background var(--inspa-fake-${l}`);
      await expect(board.getByTestId(`styles-${slug}-${l}`)).toContainText(`background-color`, { timeout: 30_000 });
      await expect(board.getByTestId(`styles-${slug}-${l}`)).toContainText(`→ ${after[l]}`);
      await expect(board.getByTestId(`result-${slug}-${l}`)).toContainText("src/billing/InvoiceTable.tsx");
      await expect(board.getByTestId(`outside-${slug}-${l}`)).toHaveCount(0);
      // #334: a one-line, plain-language headline first; file names wait behind View more.
      await expect(board.getByTestId(`headline-${slug}-${l}`)).toHaveText(`${names[l]}: new background colour on the selected element`);
      await expect(board.getByTestId(`headline-${slug}-${l}`)).not.toContainText(".tsx");
      await expect(board.getByTestId(`result-${slug}-${l}`)).toBeHidden();
    }
    const moreA = board.getByTestId(`more-${slug}-a`);
    await moreA.getByText("View more").click();
    await expect(board.getByTestId(`result-${slug}-a`)).toBeVisible();
    await expect(board.getByTestId(`result-${slug}-a`)).toContainText("src/billing/InvoiceTable.tsx");
    await moreA.getByText("View less").click();
    await expect(board.getByTestId(`result-${slug}-a`)).toBeHidden();
    // Three worktrees next to the main one, each on its own inspa/* branch.
    expect(git(app, "worktree", "list").split("\n")).toHaveLength(4);
    // The designer's own file is untouched: the agents edited the worktrees.
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  await test.step("open B full screen (#187): real size, flip to C and back with the arrow keys", async () => {
    await board.getByRole("button", { name: "Open B full screen" }).click();
    const fs = page.getByRole("dialog", { name: "Option B full screen" });
    await expect(fs).toBeVisible();
    await expect(fs.getByTestId("fullscreen-option")).toHaveText(`B · inspa/${slug}-b`);
    await expect(fs.getByTestId("fullscreen-newtab")).toHaveAttribute("href", variantUrls.b!);
    const frame = fs.locator('iframe[title="Option B full screen"]');
    // Not a scaled tile: the frame fills the window at real size.
    const box = (await frame.boundingBox())!;
    expect(box.width).toBeGreaterThan(1000);
    await expectInApp(
      page,
      () =>
        expect(page.frameLocator('iframe[title="Option B full screen"]').getByRole("columnheader", { name: "Customer" })).toHaveAttribute(
          "data-inspa-edit",
          "b",
          { timeout: 30_000 },
        ),
      90_000,
      'iframe[title="Option B full screen"]',
    );
    // The element the designer selected is outlined by the option's overlay.
    await expect(page.frameLocator('iframe[title="Option B full screen"]').locator('[data-inspa-overlay="highlight"]')).toBeVisible();

    await page.keyboard.press("ArrowRight");
    const fsC = page.getByRole("dialog", { name: "Option C full screen" });
    await expect(fsC).toBeVisible();
    await expectInApp(
      page,
      () =>
        expect(page.frameLocator('iframe[title="Option C full screen"]').getByRole("columnheader", { name: "Customer" })).toHaveAttribute(
          "data-inspa-edit",
          "c",
          { timeout: 30_000 },
        ),
      90_000,
      'iframe[title="Option C full screen"]',
    );
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("dialog", { name: "Option B full screen" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  await test.step("select B and C, view them full screen side by side with their edits outlined (#272)", async () => {
    await board.getByRole("checkbox", { name: "Select B" }).check();
    await board.getByRole("checkbox", { name: "Select C" }).check();
    await board.getByRole("button", { name: "View selected full screen (2)" }).click();
    const cmp = page.getByRole("dialog", { name: "Options B, C full screen" });
    await expect(cmp).toBeVisible();
    await expect(cmp.getByRole("button", { name: "Show edits" })).toHaveAttribute("aria-pressed", "true");
    for (const [l, name] of [["b", "Cool"], ["c", "Fresh"]] as const) {
      const L = l.toUpperCase();
      const pane = cmp.getByRole("figure", { name: `Option ${L}` });
      await expect(pane).toContainText(name);
      const box = (await pane.locator("iframe").boundingBox())!;
      expect(box.width, "half the window each").toBeGreaterThan(400);
      const f = page.frameLocator(`iframe[title="Option ${L} full screen"]`);
      await expect(f.getByRole("columnheader", { name: "Customer" })).toHaveAttribute("data-inspa-edit", l, { timeout: 30_000 });
      // The FakeAgent's edit (the <th> opening tag) is outlined and badged by the option's overlay.
      await expect(f.locator('[data-inspa-overlay="edit"]').first()).toBeVisible({ timeout: 30_000 });
      await expect(f.locator('[data-inspa-overlay="edit-badge"]').first()).toHaveText("1");
      await expect(cmp.getByTestId(`edits-count-${slug}-${l}`)).toHaveText(/^[1-9]\d* edits?/);
      // Hovering the badge lists before → after, read from the original app.
      await expect(f.locator('[data-inspa-overlay="edit-badge"]').first()).toHaveAttribute("title", /background-color: .+ → /, { timeout: 30_000 });
    }
  });

  await test.step("scrolling one pane scrolls the other (Sync scroll)", async () => {
    const cmp = page.getByRole("dialog", { name: "Options B, C full screen" });
    // Mobile width makes the demo page taller than the pane.
    await cmp.getByRole("group", { name: "Viewport" }).getByRole("button", { name: "Mobile" }).click();
    const fb = page.frameLocator('iframe[title="Option B full screen"]').locator("html");
    const fc = page.frameLocator('iframe[title="Option C full screen"]').locator("html");
    const bb = (await cmp.locator('iframe[title="Option B full screen"]').boundingBox())!;
    await expect(async () => {
      await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
      await page.mouse.wheel(0, 200);
      const yb = await fb.evaluate(() => window.scrollY);
      expect(yb).toBeGreaterThan(0);
      await expect.poll(() => fc.evaluate(() => window.scrollY), { timeout: 3000 }).toBe(yb);
    }).toPass({ timeout: 20_000 });
    await cmp.getByRole("group", { name: "Viewport" }).getByRole("button", { name: "Fit" }).click();
  });

  await test.step("pick C from the side-by-side view (#335) → back in the app with C applied; nothing pushed, no PR", async () => {
    const fs = page.getByRole("dialog", { name: "Options B, C full screen" });
    const pane = fs.getByRole("figure", { name: "Option C" });
    await pane.getByLabel("Notes for C").fill("C reads best at a glance");
    await pane.getByRole("button", { name: "Pick this one" }).click();
    await expect(fs).toBeHidden({ timeout: 120_000 });
    await expect(board).toHaveCount(0, { timeout: 60_000 });
    // Option C's edit is in the session's working tree, as one History step, and hot-reloaded in the app.
    expect(readFileSync(file, "utf8")).toContain('data-inspa-edit="c"');
    await expectInApp(page, () => expect(target).toHaveAttribute("data-inspa-edit", "c", { timeout: 20_000 }));
    await expect(page.getByTestId("undo-note")).toContainText("Picked option C");
    await expect(page.getByTestId("undo-note")).toContainText("your note is kept for the PR");
    // No push and no PR: the remote has only main, and gh was never asked for a PR.
    expect(git(remote, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
    expect(existsSync(ghLog)).toBe(false);
    // Every option's worktree, branch and dev server is gone.
    expect(git(app, "branch", "--list", "inspa/*")).toBe("");
    expect(git(app, "worktree", "list").split("\n")).toHaveLength(1);
    expect(existsSync(join(app, ".inspa", "worktrees", `${slug}-a`))).toBe(false);
    await expect(async () => {
      for (const url of Object.values(variantUrls)) expect(await isUp(url), `${url} should be stopped`).toBe(false);
    }).toPass({ timeout: 30_000 });
    // The tile's note is a session note now.
    const stored = (await page.evaluate(async () => (await fetch("/api/session/notes")).json())) as { notes: { text: string }[] };
    expect(stored.notes.map((n) => n.text)).toEqual([expect.stringContaining("C reads best at a glance")]);
  });

  let sessionBranch = "";
  await test.step("Hand off → the session's draft PR, with the picked option and its note", async () => {
    const sheet = page.getByTestId("session-handoff");
    await page.getByTestId("topbar-handoff").click();
    await expect(sheet.getByTestId("handoff-note-1")).toContainText("C reads best at a glance");
    await sheet.getByTestId("session-handoff-submit").click();
    if (isWindows) {
      // execFile("gh") can't run a shell-script stub on Windows: the handoff can't open a PR, so it
      // pushes nothing (#192) and leads with the manual steps.
      await expect(sheet.getByTestId("manual-steps")).toBeVisible({ timeout: 120_000 });
    } else {
      await expect(sheet.getByTestId("pr-url")).toHaveAttribute("href", PR_URL, { timeout: 120_000 });
    }
    sessionBranch = git(app, "branch", "--list", "--format=%(refname:short)", "inspa/*");
    expect(sessionBranch).toMatch(/^inspa\/\S+$/);
  });

  await test.step("the session branch carries option C, with no images on it; the draft PR has the note", async () => {
    const repo = isWindows ? app : remote;
    expect(git(repo, "show", `${sessionBranch}:src/billing/InvoiceTable.tsx`)).toContain('data-inspa-edit="c"');
    const branchFiles = git(repo, "ls-tree", "-r", "--name-only", sessionBranch).split("\n");
    expect(branchFiles.filter((f) => f.endsWith(".png"))).toEqual([]);
    if (!isWindows) {
      const calls = readFileSync(ghLog, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; body: string });
      expect(calls).toHaveLength(1);
      const { args, body } = calls[0]!;
      expect(args).toEqual(expect.arrayContaining(["pr", "create", "--draft", "--head", sessionBranch, "--base", "main"]));
      expect(body).toContain("Bolder header, give me 3 options");
      expect(body).toContain("C reads best at a glance");
    }
  });

  await test.step("stopping inspa stops the app's dev server too", async () => {
    const appUrl = (await page.getByTestId("app-url").textContent())!;
    await page.close();
    await killTree(inspa!);
    await expect(async () => {
      expect(await isUp(inspaUrl)).toBe(false);
      expect(await isUp(appUrl)).toBe(false);
    }).toPass({ timeout: 30_000 });
  });
});
