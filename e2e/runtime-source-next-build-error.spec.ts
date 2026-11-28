// Playwright project `runtime-source-next-build-error` (derived from this file, see e2e/projects.mjs): for each
// toolchain the spec starts its own `inspa` on a temp copy of a compat fixture with no Inspa plugin, so the page
// is served through the local proxy: `next-app-client` (Next 15.5, App Router, React 19) on webpack, the same on
// Turbopack (`next dev --turbopack`), and `vite-react19` (Vite 8, React 19).
//
// E2E for #1530, QA's rejection of PR #1629. A Client Component has a `memo` component whose <p> is on line 11:
//
//   components/qa/MemoRoot.tsx
//     10  const MemoBox = memo(function MemoBox() {
//     11    return <p className="memo">memo text</p>;
//
// One save inserts a line above `const MemoBox` AND breaks the file; 5 s later the fix is saved with the line kept.
// On webpack Next stops applying hot updates after the build error until the page is reloaded (true of plain
// `next dev`), so no React Refresh comes, and the page's elements are still the ones the old text made. Turbopack
// and Vite may redraw them after the fix; either way, what must hold:
// - no stamp on the page points at the wrong text: within a few seconds, every element of that file either has
//   no location or one whose line:column is the opening tag of the same element in the file as it is now;
//   `MemoRoot.tsx:11:10` (now `const MemoBox = memo(...)`) is never shown again;
// - if Next did not redraw the elements, they are marked out of date, and pointing at one says why with the Reload
//   preview button; after the reload p.memo is at 12:10.
//
// Before the fix the stamps were checked only when React Refresh fired, and p.memo said 11:10 forever.
import type { ChildProcess } from "node:child_process";
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { expect, test } from "@playwright/test";
// @ts-expect-error the compat harness is plain .mjs with no declarations
import { acquireLock, prepareLockfileFixture } from "../scripts/compat/lib/prepare.mjs";
import { expectInApp, git, killTree, product, removeDir, seedWorkspace, startInspa } from "./helpers";

interface Case {
  name: string;
  fixture: string;
  /** The file with the memo component, and the file whose JSX renders it, before `before`. */
  file: string;
  host: string;
  before: RegExp;
  skip: string[];
  devScript?: string;
}
const CASES: Case[] = [
  {
    name: "Next webpack",
    fixture: "next-app-client",
    file: "components/qa/MemoRoot.tsx",
    host: "app/page.tsx",
    before: /<footer/,
    skip: ["plugin"],
  },
  {
    name: "Next Turbopack",
    fixture: "next-app-client",
    file: "components/qa/MemoRoot.tsx",
    host: "app/page.tsx",
    before: /<footer/,
    skip: ["plugin"],
    devScript: "next dev --turbopack",
  },
  {
    name: "Vite React 19",
    fixture: "vite-react19",
    file: "src/qa/MemoRoot.tsx",
    host: "src/App.tsx",
    before: /<\/main>/,
    skip: ["vite.config.plugin.ts", ".vite", "dist"],
  },
];

const MEMO_ROOT = `"use client";

import { memo, useState } from "react";

export function MemoRoot() {
  const [count, setCount] = useState(0);
  return <div className="memo-root"><MemoBox /><button className="memo-count" onClick={() => setCount(count + 1)}>{count}</button></div>;
}

const MemoBox = memo(function MemoBox() {
  return <p className="memo">memo text</p>;
});
`;
const MOVED = MEMO_ROOT.replace("const MemoBox", "// moved\nconst MemoBox");
const BROKEN = MOVED.replace("export function MemoRoot() {", "export function MemoRoot() {{{");

async function setUp(c: Case): Promise<{ tmp: string; child: ChildProcess; url: string }> {
  const fixture = join(product, "scripts", "compat", "test", "fixtures", c.fixture);
  // The fixture's own packages, from the harness's cache (installed there if this lockfile never was).
  const release = (await acquireLock()) as () => Promise<void> | void;
  let modules: string;
  try {
    modules = join((prepareLockfileFixture(fixture, c.fixture) as { workDir: string }).workDir, "node_modules");
  } finally {
    await release();
  }
  const tmp = mkdtempSync(join(product, "examples", ".e2e-next-build-error-"));
  cpSync(fixture, tmp, {
    recursive: true,
    filter: (src) => !["node_modules", ".next", "compat.json", ...c.skip].includes(basename(src)),
  });
  // Turbopack refuses a `node_modules` link that leads out of the project: it gets a copy (a clone where the disk can).
  if (c.devScript?.includes("--turbopack")) cpSync(modules, join(tmp, "node_modules"), { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
  else symlinkSync(modules, join(tmp, "node_modules"), "dir");
  mkdirSync(join(tmp, dirname(c.file)), { recursive: true });
  writeFileSync(join(tmp, c.file), MEMO_ROOT);
  const hostPath = join(tmp, c.host);
  const source = readFileSync(hostPath, "utf8");
  const at = c.before.exec(source);
  if (!at) throw new Error(`the fixture's ${c.host} no longer matches ${c.before}: update this spec`);
  const from = relative(dirname(c.host), c.file.replace(/\.tsx$/, ""));
  writeFileSync(hostPath, `import { MemoRoot } from "./${from}";\n${source.slice(0, at.index)}<MemoRoot />\n      ${source.slice(at.index)}`.replace(`"./../`, `"../`));
  if (c.devScript) {
    const pkg = JSON.parse(readFileSync(join(tmp, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    pkg.scripts.dev = c.devScript;
    writeFileSync(join(tmp, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  }
  // Turbopack takes the folder of the outermost lockfile (product/ here) as its `[project]`, and names files from
  // there: this copy is the project. (An app inside a workspace is the PR's known gap: no location, not a wrong one.)
  if (c.devScript?.includes("--turbopack")) {
    writeFileSync(join(tmp, "next.config.mjs"), `/** @type {import("next").NextConfig} */\nexport default { turbopack: { root: ${JSON.stringify(tmp)} } };\n`);
  }
  writeFileSync(join(tmp, ".gitignore"), "node_modules\n.next\n");
  git(tmp, "init", "-q", "-b", "main");
  git(tmp, "add", "-A");
  git(tmp, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  seedWorkspace(tmp);
  const started = await startInspa(tmp);
  return {
    tmp,
    child: started.child,
    url: new URL("/?view=editor", started.url).toString(),
  };
}

/** Every stamp from `file` on the page: its location and the element's tag. */
async function stampsOf(app: ReturnType<import("@playwright/test").Page["frameLocator"]>, file: string): Promise<{ src: string; tag: string }[]> {
  return app.locator("html").evaluate(
    (_, file) =>
      Array.from(document.querySelectorAll("[data-inspa-src]"))
        .map((el) => ({
          src: el.getAttribute("data-inspa-src")!,
          tag: el.tagName.toLowerCase(),
        }))
        .filter((s) => s.src.startsWith(`${file}:`)),
    file
  );
}

/** The stamps that do not point at the opening tag of the same element in `text`. */
function wrong(stamps: { src: string; tag: string }[], text: string): string[] {
  const lines = text.split("\n");
  return stamps
    .filter(({ src, tag }) => {
      const [line, column] = src.split(":").slice(-2).map(Number) as [number, number];
      return !(lines[line - 1] ?? "").slice(column - 1).startsWith(`<${tag}`);
    })
    .map(({ src, tag }) => `${tag} ${src}`);
}

// One dev server at a time: the three cases run in order in one worker (not in parallel, as the config has it).
test.describe.configure({ mode: "default" });

for (const c of CASES) {
  test.describe(c.name, () => {
    let tmp = "";
    let inspa: ChildProcess | undefined;
    let inspaUrl = "";
    const FILE = c.file;

    test.beforeAll(async () => {
      test.setTimeout(900_000);
      ({ tmp, child: inspa, url: inspaUrl } = await setUp(c));
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (tmp) await removeDir(tmp);
      expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
    });

    test(`${c.name}: a save that breaks the build, then the fix: no wrong location is shown, and Reload preview brings the right one`, async ({ page }) => {
      test.setTimeout(300_000);
      await page.goto(inspaUrl);
      const app = page.frameLocator('iframe[title="Your app"]');
      const memo = app.locator("p.memo");
      const filePath = join(tmp, FILE);
      await expectInApp(
        page,
        () =>
          expect(memo).toHaveAttribute("data-inspa-src", `${FILE}:11:10`, {
            timeout: 60_000,
          }),
        240_000
      );
      expect(wrong(await stampsOf(app, FILE), MEMO_ROOT)).toEqual([]);
      await app.locator("html").evaluate(() => ((window as unknown as { __e2eSame?: boolean }).__e2eSame = true));

      await test.step("a line inserted above MemoBox and a syntax error in one save; 5 s later the fix, with the line kept", async () => {
        writeFileSync(filePath, BROKEN);
        await page.waitForTimeout(5000);
        writeFileSync(filePath, MOVED);
      });

      let redrawn = false;
      await test.step("within a few seconds no stamp points at the wrong text, and none does for 20 s", async () => {
        await expect
          .poll(async () => wrong(await stampsOf(app, FILE), MOVED), {
            timeout: 10_000,
          })
          .toEqual([]);
        for (let waited = 0; waited < 20_000; waited += 1000) {
          await page.waitForTimeout(1000);
          expect(wrong(await stampsOf(app, FILE), MOVED)).toEqual([]);
          expect(await app.locator(`[data-inspa-src="${FILE}:11:10"]`).count()).toBe(0);
        }
        redrawn = (await memo.getAttribute("data-inspa-src")) === `${FILE}:12:10`;
      });

      await test.step("what the dev server did not redraw is marked out of date; pointing at p.memo says why; Reload preview fixes it", async () => {
        const same = await app.locator("html").evaluate(() => (window as unknown as { __e2eSame?: boolean }).__e2eSame === true);
        test.info().annotations.push({
          type: "dev server",
          description: redrawn ? "redrew the elements after the fix" : "applied no hot update after the build error",
        });
        console.log(`[${c.name}] ${redrawn ? "the dev server redrew the elements after the fix" : "no hot update after the build error: elements marked out of date"}`);
        if (!redrawn) {
          expect(same).toBe(true); // the same page, not a reload the dev server did by itself
          await expect(memo).toHaveAttribute("data-inspa-stale", "src");
          await expect(memo).not.toHaveAttribute("data-inspa-src", /.*/);
          await app.locator("h1").first().click();
          await memo.hover();
          const notice = app.locator('[data-inspa-overlay="stale"]');
          await expect(notice).toContainText("drawn before its file last changed", { timeout: 10_000 });
          await memo.hover();
          await app.locator('button[data-inspa-overlay="stale-reload"]').click();
        }
        await expect(memo).toHaveAttribute("data-inspa-src", `${FILE}:12:10`, { timeout: 60_000 });
        expect(wrong(await stampsOf(app, FILE), MOVED)).toEqual([]);
        expect(readFileSync(filePath, "utf8")).toBe(MOVED);
      });
    });
  });
}
