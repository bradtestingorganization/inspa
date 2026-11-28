// Playwright project `runtime-source-stale-code` (derived from this file, see e2e/projects.mjs): the spec starts its
// own `inspa` on a temp copy of the compat fixture `vite-react18` (Vite 8, React 18.3.1, no Inspa plugin).
//
// E2E for #1422, QA's second round, defect A. On React 18 the numbers of a source location are compiled into the
// code that makes the element, and a FUNCTION kept in state goes on making elements with the old numbers after a
// hot update. Such an element is new, so dating it by when it appeared calls it fresh:
//
//   src/qa/Cols.tsx
//     4   const [name] = useState(() => () => <b className="lede">Name</b>);
//     5   const [role] = useState(() => () => <b className="lede">Role</b>);
//
// An import line is added above. "Role" is really at 6:39 now, and the old function still says 5:39, which is
// "Name". What must hold:
// - the page gives "Role" (and "Name") no location, marks them, and says why on hover: an element is dated by the
//   module version whose code made it;
// - the server refuses the edit even from a client that gets this wrong: `text-edit` at 5:39 with a token made of
//   the file's CURRENT identity and the mark of what was selected ("Role") is 409, and "Name" is not rewritten;
// - after Reload preview the same edit goes through, to "Role".
//
// The fixture has its own lockfile. Its packages are installed once per lockfile into the compat harness's cache
// (scripts/compat/lib/prepare.mjs: `npm ci`, under the harness's machine-wide lock) and linked into the copy.
import type { ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
// @ts-expect-error the compat harness is plain .mjs with no declarations
import { acquireLock, prepareLockfileFixture } from "../scripts/compat/lib/prepare.mjs";
import { expectInApp, git, killTree, product, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const COLS = `import { useRef, useState } from "react";

export function Cols() {
  const [name] = useState(() => () => <b className="lede">Name</b>);
  const [role] = useState(() => () => <b className="lede">Role</b>);
  return <div>{name()} {role()}</div>;
}
`;
const FILE = "src/qa/Cols.tsx";

test.beforeAll(async () => {
  test.setTimeout(600_000);
  const fixture = join(product, "scripts", "compat", "test", "fixtures", "vite-react18");
  // The fixture's own packages, from the harness's cache (installed there if this lockfile never was).
  const release = (await acquireLock()) as () => Promise<void> | void;
  let modules: string;
  try {
    modules = join((prepareLockfileFixture(fixture, "vite-react18") as { workDir: string }).workDir, "node_modules");
  } finally {
    await release();
  }
  tmp = mkdtempSync(join(product, "examples", ".e2e-runtime-stale-code-"));
  cpSync(fixture, tmp, { recursive: true, filter: (src) => !["node_modules", ".vite", "dist", "vite.config.plugin.ts", "compat.json"].includes(basename(src)) });
  symlinkSync(modules, join(tmp, "node_modules"), "dir");
  mkdirSync(join(tmp, "src", "qa"));
  writeFileSync(join(tmp, FILE), COLS);
  const app = join(tmp, "src", "App.tsx");
  const source = readFileSync(app, "utf8");
  const main = /<\/main>/.exec(source);
  if (!main) throw new Error("the fixture's App.tsx no longer has a <main>: update this spec");
  writeFileSync(app, `import { Cols } from "./qa/Cols";\n${source.slice(0, main.index)}<Cols />\n    ${source.slice(main.index)}`);
  writeFileSync(join(tmp, ".gitignore"), "node_modules\n");
  git(tmp, "init", "-q", "-b", "main");
  git(tmp, "add", "-A");
  git(tmp, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  seedWorkspace(tmp);
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface Mark {
  tag: string;
  text: string;
}
interface Selected {
  src: string;
  rev?: Record<string, string>;
  mark?: Mark;
  tokens?: Record<string, string>;
}

test("React 18: a function kept in state makes elements with stale numbers; no location on the page, and the server refuses the edit", async ({ page }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const w = window as unknown as { __selects: unknown[] };
    w.__selects = [];
    window.addEventListener("message", (event) => {
      const d = event.data as { type?: string } | null;
      if (d && d.type === "inspa:select") w.__selects.push(d);
    });
  });
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const name = app.locator("b.lede", { hasText: "Name" });
  const role = app.locator("b.lede", { hasText: "Role" });
  const title = app.locator("h1").first();
  await expectInApp(page, () => expect(role).toHaveAttribute("data-inspa-src", `${FILE}:5:39`, { timeout: 30_000 }));
  expect(await app.locator("html").evaluate(() => [...((window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__: { renderers: Map<number, { version: string }> } }).__REACT_DEVTOOLS_GLOBAL_HOOK__.renderers.values())][0]!.version)).toMatch(/^18\./);

  const select = async (target: typeof role, other: typeof role): Promise<Selected> => {
    await other.click();
    await page.waitForTimeout(700);
    const seen = await page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length);
    await target.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length), { timeout: 15_000 }).toBeGreaterThan(seen);
    await page.waitForTimeout(200);
    return page.evaluate(() => (window as unknown as { __selects: Selected[] }).__selects.at(-1)!);
  };
  /** Click `target` (an element with no location) and return how many selections it reported: none, and never what is around it (#1611). */
  const selectsNothing = async (target: typeof role, other: typeof role): Promise<number> => {
    await other.click();
    await page.waitForTimeout(700);
    const seen = await page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length);
    await target.click();
    await page.waitForTimeout(1200);
    return (await page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length)) - seen;
  };
  /** `src` is a plain location, or the token the page gave for it. */
  const textEdit = (src: string, text: string) =>
    page.evaluate(
      async ({ src, text }) => {
        const res = await fetch("/api/text-edit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ src, text }) });
        return { status: res.status, body: (await res.json()) as { ok?: boolean; reason?: string; why?: string } };
      },
      { src, text },
    );
  const currentRev = () => app.locator("html").evaluate(async (_, file) => ((await (await fetch(`/__inspa/rev?f=${encodeURIComponent(file)}`)).json()) as { revs: Record<string, string> }).revs[file]!, FILE);
  const cols = join(tmp, FILE);
  let before: Selected;

  await test.step("a fresh page: Name is 4:39, Role is 5:39", async () => {
    await expect(name).toHaveAttribute("data-inspa-src", `${FILE}:4:39`);
    before = await select(role, title);
    expect(before.src).toBe(`${FILE}:5:39`);
    expect(before.mark).toMatchObject({ tag: "b" });
    expect(before.rev?.[FILE]).toBe(await currentRev());
    await app.locator("html").evaluate(() => ((window as unknown as { __e2eSame?: boolean }).__e2eSame = true));
  });

  await test.step("an import line is added above: the old functions go on making the elements, which get no location", async () => {
    writeFileSync(cols, COLS.replace(`from "react";\n`, `from "react";\nimport { useId } from "react";\n`));
    await expect(role).toHaveAttribute("data-inspa-stale", "src", { timeout: 30_000 });
    await expect(name).toHaveAttribute("data-inspa-stale", "src");
    for (const element of [role, name]) await expect(element).not.toHaveAttribute("data-inspa-src", /.*/);
    expect(await app.locator("html").evaluate(() => (window as unknown as { __e2eSame?: boolean }).__e2eSame)).toBe(true);
    // 5:39 is "Name" in the new text. Nothing on the page may say it, and it stays that way through more renders.
    await page.waitForTimeout(1500);
    expect(await app.locator(`[data-inspa-src="${FILE}:5:39"], [data-inspa-src="${FILE}:4:39"]`).count()).toBe(0);
    expect(await selectsNothing(role, title)).toBe(0);
    await role.hover();
    await expect(app.locator('[data-inspa-overlay="stale"]')).toContainText("drawn before its file last changed", { timeout: 10_000 });
  });

  await test.step("the server refuses the edit whatever the client believes, and Name is not rewritten", async () => {
    const text = readFileSync(cols, "utf8");
    expect(text.split("\n")[4]).toContain(">Name<"); // line 5
    const rev = await currentRev();
    const held = before.tokens![before.src]!;
    expect(held).toBe(`${before.src}#${before.rev![FILE]}.${before.mark!.text}`);
    expect(rev).not.toBe(before.rev![FILE]);
    const attempts: [string, string, string][] = [
      // The reviewer's client: the element stamped from the old function, dated as fresh, so it sends the current rev.
      ["the current rev with what was selected (Role)", `${before.src}#${rev}.${before.mark!.text}`, "mark"],
      ["the held token", held, "rev"],
      ["the plain location", before.src, "no-token"],
      ["the plain location, no column", `${FILE}:5`, "no-token"],
    ];
    for (const [what, src, why] of attempts) {
      const answer = await textEdit(src, "Assignee");
      expect([what, answer.status, answer.body.reason, answer.body.why]).toEqual([what, 409, "stale-source", why]);
    }
    expect(readFileSync(cols, "utf8")).toBe(text);
    await expect(name).toHaveText("Name");
  });

  await test.step("after Reload preview Role is 6:39, and the same edit goes through to it", async () => {
    await role.hover();
    await app.locator('button[data-inspa-overlay="stale-reload"]').click();
    await expect(role).toHaveAttribute("data-inspa-src", `${FILE}:6:39`, { timeout: 60_000 });
    await expect(name).toHaveAttribute("data-inspa-src", `${FILE}:5:39`);
    const fresh = await select(role, title);
    expect(fresh.src).toBe(`${FILE}:6:39`);
    const done = await textEdit(fresh.tokens![fresh.src]!, "Assignee");
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const text = readFileSync(cols, "utf8");
    expect(text).toContain(`<b className="lede">Name</b>`);
    expect(text).toContain(`<b className="lede">Assignee</b>`);
    await expect(app.locator("b.lede", { hasText: "Assignee" })).toBeVisible({ timeout: 30_000 });
  });
});
