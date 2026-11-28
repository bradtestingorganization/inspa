// Playwright project `runtime-source-hot-update` (derived from this file, see e2e/projects.mjs): the spec starts
// its own `inspa` on a temp copy of the demo (Vite 8, React 19) whose vite.config has the Inspa plugin taken out.
//
// E2E for #1422: without the build plugin, after a REAL hot update a source location on the page is either right
// for the file as it is now, or it is not there. And the server refuses an edit made from an out-of-date one.
//
// The two shapes a hot update does not draw again (found by QA on PR #1566):
// - `src/qa/MemoPair.tsx` uses a `memo` component from another file twice, on lines 6 and 7. An import line is
//   added above, so both move down one; the tiles skip their render. The second tile's old call site (7:7) is now
//   the FIRST tile's line: it must not be on the page, and an edit that claims it, with the identity of the text
//   the page saw, must be refused and must not rename the first tile.
// - (QA's later rounds) the server is the authority: with the file changed under a held selection, the same edit
//   with a plain location (however it is spelled), with the held token, or with the file's current identity and
//   the old place, is refused, and "plain a" is neither rewritten nor deleted for "plain b".
// - `src/qa/Twins.tsx` has three elements with the same opening tag (second test). Deleting "one" and at once
//   editing a held "two" is refused and "three" is untouched; through the editor itself, an edit of "two" after
//   the delete, and after a line is added above, changes "two".
// - `src/qa/Limits.tsx` keeps one element in state and one in a ref. Three lines are added above: those two
//   elements must lose their location (not keep the old one), pointing at one says why, and the button in that
//   notice reloads the page, after which every location is the new one.
//
// Runs against a throwaway copy of examples/invoices (examples/.e2e-runtime-hot-<random>/, gitignored).
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const TILE = `import { memo } from "react";
export const Tile = memo(function Tile({ title }: { title: string }) { return <address>{title}</address>; });
`;
const MEMO_PAIR = `import { Tile } from "./Tile";

export function MemoPair() {
  return (
    <div>
      <Tile title="first card" />
      <Tile title="second card" />
      <p className="lede">plain a</p>
      <p className="lede">plain b</p>
    </div>
  );
}
`;
const LI = `<li className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">`;
const TWINS = `export function Twins() {
  return (
    <ul>
      ${LI}one</li>
      ${LI}two</li>
      ${LI}three</li>
    </ul>
  );
}
`;
const LIMITS = `import { useRef, useState } from "react";

export function Limits() {
  // One element kept in state (line 7) and one kept in a ref (line 8):
  // a hot update of this file does not make them again.
  //
  const [held] = useState(<var>element kept in state</var>);
  const ref = useRef(<cite>kept in a ref</cite>);
  return (
    <section>
      {held}
      {ref.current}
      <em>drawn again</em>
    </section>
  );
}
`;

/** The demo's vite.config without the Inspa plugin (as in zero-config.spec.ts). */
function withoutPlugin(source: string): string {
  const imported = /^import\s+(\w+)\s+from\s+["']@inspa\/vite-plugin["'];?[ \t]*\r?\n/m.exec(source);
  if (!imported) throw new Error("the demo's vite.config no longer imports @inspa/vite-plugin: update this spec");
  const out = source.replace(imported[0], "");
  const call = new RegExp(`\\b${imported[1]}\\(`).exec(out);
  if (!call) throw new Error("the demo's vite.config no longer calls the Inspa plugin: update this spec");
  let end = call.index + call[0].length;
  for (let depth = 1; depth > 0 && end < out.length; end++) {
    if (out[end] === "(") depth++;
    else if (out[end] === ")") depth--;
  }
  const after = /^\s*,\s*/.exec(out.slice(end));
  return out.slice(0, call.index) + out.slice(end + (after ? after[0].length : 0));
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-runtime-hot-");
  const config = join(tmp, "vite.config.ts");
  writeFileSync(config, withoutPlugin(readFileSync(config, "utf8")));
  mkdirSync(join(tmp, "src", "qa"));
  writeFileSync(join(tmp, "src", "qa", "Tile.tsx"), TILE);
  writeFileSync(join(tmp, "src", "qa", "MemoPair.tsx"), MEMO_PAIR);
  writeFileSync(join(tmp, "src", "qa", "Limits.tsx"), LIMITS);
  writeFileSync(join(tmp, "src", "qa", "Twins.tsx"), TWINS);
  // Render both from the demo's App, inside its <main>.
  const app = join(tmp, "src", "App.tsx");
  const source = readFileSync(app, "utf8");
  const main = /<\/main>/.exec(source);
  if (!main) throw new Error("the demo's App.tsx no longer has a <main>: update this spec");
  writeFileSync(app, `import { MemoPair } from "./qa/MemoPair";\nimport { Limits } from "./qa/Limits";\nimport { Twins } from "./qa/Twins";\n${source.slice(0, main.index)}<MemoPair />\n        <Limits />\n        <Twins />\n      ${source.slice(main.index)}`);
  git(tmp, "add", "-A");
  git(tmp, "commit", "-q", "-m", "no Inspa plugin, QA shapes", "--no-gpg-sign");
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
  usage?: string;
  rev?: Record<string, string>;
  mark?: Mark;
  usageMark?: Mark;
  tokens?: Record<string, string>;
}
/** The token the page gave for a location: the location bound to its file's text and to what is written there. */
const tokenOf = (selected: Selected, location: string): string => selected.tokens![location]!;

test("after a real hot update a runtime location is right or absent, and an edit from a stale one is refused", async ({ page }) => {
  test.setTimeout(240_000);
  // Every selection the app frame reports to the Inspa page.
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
  const first = app.locator("address", { hasText: "first card" });
  const second = app.locator("address", { hasText: "second card" });
  const held = app.locator("var");
  const kept = app.locator("cite");
  const again = app.locator("em", { hasText: "drawn again" });
  await expectInApp(page, () => expect(second).toHaveAttribute("data-inspa-usage", "src/qa/MemoPair.tsx:7:7", { timeout: 30_000 }));

  /** Click `target` in the app and return the selection it reported. */
  const select = async (target: typeof second, other: typeof second): Promise<Selected> => {
    await other.click(); // a click on the selected element need not report again
    await page.waitForTimeout(700); // two clicks within ~500 ms are a double-click
    const seen = await page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length);
    await target.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length), { timeout: 15_000 }).toBeGreaterThan(seen);
    await page.waitForTimeout(200);
    return page.evaluate(() => (window as unknown as { __selects: Selected[] }).__selects.at(-1)!);
  };
  /** Click `target` (an element with no location) and return how many selections it reported: none, and never what is around it (#1611). */
  const selectsNothing = async (target: typeof second, other: typeof second): Promise<number> => {
    await other.click();
    await page.waitForTimeout(700);
    const seen = await page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length);
    await target.click();
    await page.waitForTimeout(1200);
    return (await page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length)) - seen;
  };
  /** A POST to an edit route from the Inspa page. A location is a plain string, or the token the page gave for it. */
  const post = (route: string, body: Record<string, unknown>) =>
    page.evaluate(
      async ({ route, body }) => {
        const res = await fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        return { status: res.status, body: (await res.json()) as { ok?: boolean; reason?: string; why?: string; error?: string } };
      },
      { route, body },
    );
  const propEdit = (src: string, value: string) => post("/api/prop-edit", { src, name: "title", value: { kind: "string", value } });
  const noReloadMark = () => app.locator("html").evaluate(() => (window as unknown as { __e2eSame?: boolean }).__e2eSame === true);
  const memoPair = join(tmp, "src", "qa", "MemoPair.tsx");
  const limits = join(tmp, "src", "qa", "Limits.tsx");
  let before: Selected;
  let plainB: Selected;

  await test.step("a fresh page: every shape has the build plugin's location, and the selection carries the files' identity", async () => {
    await expect(first).toHaveAttribute("data-inspa-usage", "src/qa/MemoPair.tsx:6:7");
    await expect(first).toHaveAttribute("data-inspa-src", "src/qa/Tile.tsx:2:79");
    await expect(held).toHaveAttribute("data-inspa-src", "src/qa/Limits.tsx:7:27");
    await expect(kept).toHaveAttribute("data-inspa-src", "src/qa/Limits.tsx:8:22");
    await expect(again).toHaveAttribute("data-inspa-src", "src/qa/Limits.tsx:13:7");
    before = await select(second, first);
    expect(before.usage).toBe("src/qa/MemoPair.tsx:7:7");
    expect(Object.keys(before.rev ?? {}).sort()).toEqual(["src/qa/MemoPair.tsx", "src/qa/Tile.tsx"]);
    expect(before.mark).toMatchObject({ tag: "address" });
    expect(before.usageMark).toMatchObject({ tag: "Tile" });
    // (Not `first` as the other element: the selection's "parent" button sits on it while the second tile is selected.)
    plainB = await select(app.locator("p", { hasText: "plain b" }), again);
    expect(plainB.src).toBe("src/qa/MemoPair.tsx:9:7");
    expect(plainB.mark).toMatchObject({ tag: "p" });
    await app.locator("html").evaluate(() => ((window as unknown as { __e2eSame?: boolean }).__e2eSame = true));
  });

  await test.step("an import line is added above two memo tiles: their old call sites are not on the page", async () => {
    writeFileSync(memoPair, MEMO_PAIR.replace(`import { Tile } from "./Tile";\n`, `import { Tile } from "./Tile";\nimport { useId } from "react";\n`));
    // Location-or-absent: the second tile says 8:7 (drawn again) or has no usage and is marked. Here it skipped its render.
    await expect(second).toHaveAttribute("data-inspa-stale", "usage", { timeout: 30_000 });
    await expect(second).not.toHaveAttribute("data-inspa-usage", /.*/);
    await expect(first).not.toHaveAttribute("data-inspa-usage", /.*/);
    // Their own file did not change: still selectable, at the right place.
    await expect(second).toHaveAttribute("data-inspa-src", "src/qa/Tile.tsx:2:79");
    expect(await noReloadMark(), "a hot update, not a page load").toBe(true);
    // 7:7 is now the first tile's line. Nothing on the page may say it.
    expect(await app.locator('[data-inspa-usage="src/qa/MemoPair.tsx:7:7"], [data-inspa-src="src/qa/MemoPair.tsx:7:7"]').count()).toBe(0);
    const now = await select(second, again);
    expect(now.src).toBe("src/qa/Tile.tsx:2:79");
    expect(now.usage).toBeUndefined();
  });

  await test.step("an edit that still claims the old call site is refused, and the first tile keeps its title", async () => {
    const text = readFileSync(memoPair, "utf8");
    expect(text.split("\n")[6]).toContain(`title="first card"`); // line 7 is the first tile now
    const refused = await propEdit(tokenOf(before, before.usage!), "RENAMED");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ ok: false, reason: "stale-source", why: "rev" });
    expect((await propEdit(before.usage!, "RENAMED")).body).toMatchObject({ reason: "stale-source", why: "no-token" });
    expect(refused.body.error).toMatch(/Reload the preview/);
    expect(readFileSync(memoPair, "utf8")).toBe(text);
    await expect(first).toHaveText("first card");
  });

  await test.step("the server is the authority: no token, any spelling, the held token, a token for another place: all refused", async () => {
    const text = readFileSync(memoPair, "utf8");
    expect(text.split("\n")[8]).toContain("plain a"); // line 9 is "plain a" now; the page selected "plain b" there
    const held = tokenOf(plainB, plainB.src);
    const [rev, mark] = held.slice(held.indexOf("#") + 1).split(".");
    const currentRev = await app.locator("html").evaluate(async () => ((await (await fetch("/__inspa/rev?f=src%2Fqa%2FMemoPair.tsx")).json()) as { revs: Record<string, string> }).revs["src/qa/MemoPair.tsx"]!);
    expect(rev).not.toBe(currentRev);
    const attempts: [string, string, string][] = [
      ["the plain location", plainB.src, "no-token"],
      ["./ in front", `./${plainB.src}`, "no-token"],
      ["the absolute path", `${tmp.replace(/\\/g, "/")}/${plainB.src}`, "no-token"],
      ["no column", plainB.src.replace(/:\d+$/, ""), "no-token"],
      ["a trailing space", `${plainB.src} `, "no-token"],
      ["a doubled slash", plainB.src.replace("src/", "src//"), "no-token"],
      ["the held token", held, "rev"],
      ["the file's current identity with the old place", `${plainB.src}#${currentRev}.${mark}`, "mark"],
      ["the held proof under another spelling", `./${plainB.src}#${rev}.${mark}`, "rev"],
    ];
    for (const [what, src, why] of attempts) {
      const answer = await post("/api/text-edit", { src, text: "CHANGED" });
      expect([what, answer.status, answer.body.reason, answer.body.why]).toEqual([what, 409, "stale-source", why]);
      const gone = await post("/api/structure", { op: "delete", srcs: [src] });
      expect([what, gone.status, gone.body.reason]).toEqual([what, 409, "stale-source"]);
    }
    // The same for a prop edit at the held usage, plain: the first tile is not renamed.
    expect((await propEdit(before.usage!, "RENAMED")).status).toBe(409);
    expect(readFileSync(memoPair, "utf8")).toBe(text);
    await expect(app.locator("p", { hasText: "plain a" })).toBeVisible();
  });

  await test.step("QA round 4: an agent is not sent to the wrong element. Options for the held plain b: refused, no option branch", async () => {
    // As in the reviewer's reproduction, the change is committed, so an option would branch from it.
    git(tmp, "add", "-A");
    git(tmp, "commit", "-q", "-m", "a line above", "--no-gpg-sign");
    const branches = () => git(tmp, "branch", "--list", "--all").trim();
    const worktrees = () => git(tmp, "worktree", "list").trim();
    const baseline = [branches(), worktrees()];
    const selection = (src: string) => ({ src, component: "MemoPair", tag: "p", text: "plain b" });
    for (const route of ["/api/variants", "/api/variants/plan", "/api/edit-plan", "/api/component-preview"]) {
      for (const [what, src, why] of [["plain", plainB.src, "no-token"], ["the held token", tokenOf(plainB, plainB.src), "rev"]] as const) {
        const answer = await post(route, { prompt: "make this text red", selection: selection(src), n: 1 });
        expect([route, what, answer.status, answer.body.reason, answer.body.why]).toEqual([route, what, 409, "stale-source", why]);
      }
    }
    // The agent's direct edit, with a current place for the element and a stale call site: refused too.
    const mixed = await post("/api/edit", { prompt: "make this text red", selection: { src: tokenOf(before, before.src), usage: before.usage } });
    expect([mixed.status, mixed.body.reason]).toEqual([409, "stale-source"]);
    expect([branches(), worktrees()]).toEqual(baseline);
    expect(branches()).not.toContain("make-this-text-red");
    expect(readFileSync(memoPair, "utf8")).toContain("plain a");
  });

  await test.step("three lines are added above elements kept in state and in a ref: they lose their location, the rest follows", async () => {
    writeFileSync(limits, LIMITS.replace("export function Limits", "// one\n// two\n// three\nexport function Limits"));
    await expect(again).toHaveAttribute("data-inspa-src", "src/qa/Limits.tsx:16:7", { timeout: 30_000 });
    for (const element of [held, kept]) {
      await expect(element).toHaveAttribute("data-inspa-stale", "src");
      await expect(element).not.toHaveAttribute("data-inspa-src", /.*/);
      await expect(element).not.toHaveAttribute("data-inspa-component", /.*/);
    }
    expect(await noReloadMark()).toBe(true);
    // Lines 7 and 8 are comments now.
    expect(await app.locator('[data-inspa-src="src/qa/Limits.tsx:7:27"], [data-inspa-src="src/qa/Limits.tsx:8:22"]').count()).toBe(0);
    // A click on one selects nothing: not the element at an old line, and not what is around it (#1611).
    expect(await selectsNothing(held, again)).toBe(0);
  });

  await test.step("pointing at one says why, and its button reloads the preview: every location is the new one", async () => {
    await held.hover();
    const notice = app.locator('[data-inspa-overlay="stale"]');
    await expect(notice).toBeVisible({ timeout: 10_000 });
    await expect(notice).toContainText("drawn before its file last changed");
    // The overlay's layer is hidden from the accessibility tree (it is drawn over the app), so the button is found by its mark.
    const reload = notice.locator('button[data-inspa-overlay="stale-reload"]');
    await expect(reload).toHaveText("Reload preview");
    await reload.click();
    await expect(held).toHaveAttribute("data-inspa-src", "src/qa/Limits.tsx:10:27", { timeout: 60_000 });
    await expect(kept).toHaveAttribute("data-inspa-src", "src/qa/Limits.tsx:11:22");
    await expect(first).toHaveAttribute("data-inspa-usage", "src/qa/MemoPair.tsx:7:7");
    await expect(second).toHaveAttribute("data-inspa-usage", "src/qa/MemoPair.tsx:8:7");
    expect(await app.locator("[data-inspa-stale]").count()).toBe(0);
    expect(await noReloadMark(), "the page was loaded again").toBe(false);
  });

  await test.step("from the reloaded page the same edit goes through, to the second tile", async () => {
    const fresh = await select(second, first);
    expect(fresh.usage).toBe("src/qa/MemoPair.tsx:8:7");
    const done = await propEdit(tokenOf(fresh, fresh.usage!), "RENAMED");
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const text = readFileSync(memoPair, "utf8");
    expect(text).toContain(`<Tile title="first card" />`);
    expect(text).toContain(`<Tile title="RENAMED" />`);
    await expect(app.locator("address", { hasText: "RENAMED" })).toBeVisible({ timeout: 30_000 });
  });
});

test("identical siblings: an edit after Inspa's own delete, or after a line is added, never lands on the neighbour", async ({ page }) => {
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
  const twins = join(tmp, "src", "qa", "Twins.tsx");
  writeFileSync(twins, TWINS);
  const item = (text: string) => app.locator("li", { hasText: new RegExp(`^${text}$`) });
  const heading = app.locator("em", { hasText: "drawn again" });
  await expectInApp(page, () => expect(item("two")).toHaveAttribute("data-inspa-src", "src/qa/Twins.tsx:5:7", { timeout: 30_000 }));
  const select = async (target: ReturnType<typeof item>): Promise<Selected> => {
    await heading.click();
    await page.waitForTimeout(700);
    const seen = await page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length);
    await target.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __selects: unknown[] }).__selects.length), { timeout: 15_000 }).toBeGreaterThan(seen);
    await page.waitForTimeout(200);
    return page.evaluate(() => (window as unknown as { __selects: Selected[] }).__selects.at(-1)!);
  };
  const post = (route: string, body: Record<string, unknown>) =>
    page.evaluate(
      async ({ route, body }) => {
        const res = await fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        return { status: res.status, body: (await res.json()) as { ok?: boolean; reason?: string; why?: string } };
      },
      { route, body },
    );
  /** Edit an element's text the way a designer does: double-click it in the preview, type, Enter. */
  const retype = async (target: ReturnType<typeof item>, text: string) => {
    await select(target);
    await page.waitForTimeout(600);
    await target.dblclick();
    await app.locator("[contenteditable]").first().waitFor({ state: "attached", timeout: 10_000 });
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
  };
  const source = () => readFileSync(twins, "utf8");

  await test.step("QA round 3, defect 2 at the API: delete one, then at once edit the held two", async () => {
    const one = await select(item("one"));
    const two = await select(item("two"));
    expect([one.src, two.src]).toEqual(["src/qa/Twins.tsx:4:7", "src/qa/Twins.tsx:5:7"]);
    expect((await post("/api/structure", { op: "delete", srcs: [tokenOf(one, one.src)] })).status).toBe(200);
    const after = source();
    expect(after).toBe(TWINS.replace(`      ${LI}one</li>\n`, ""));
    // Before the page has caught up: 5:7 is "three" in the new text.
    const edit = await post("/api/text-edit", { src: tokenOf(two, two.src), text: "CHANGED" });
    expect([edit.status, edit.body.reason, edit.body.why]).toEqual([409, "stale-source", "rev"]);
    const again = await post("/api/structure", { op: "delete", srcs: [tokenOf(one, one.src)] }); // a key repeat
    expect([again.status, again.body.reason]).toEqual([409, "stale-source"]);
    expect(source()).toBe(after);
  });

  await test.step("through the editor: after the delete, editing two changes two, and three stays", async () => {
    await expect(item("one")).toHaveCount(0, { timeout: 30_000 });
    await expect(item("two")).toHaveAttribute("data-inspa-src", "src/qa/Twins.tsx:4:7", { timeout: 30_000 });
    await retype(item("two"), "second");
    await expect.poll(source, { timeout: 30_000 }).toContain(`${LI}second</li>`);
    expect(source()).toContain(`${LI}three</li>`);
    expect(source()).not.toContain(`${LI}two</li>`);
    await expect(item("second")).toBeVisible({ timeout: 30_000 });
  });

  await test.step("QA round 3, defect 3: a line is added above three identical opening tags", async () => {
    writeFileSync(twins, TWINS);
    await expect(item("two")).toHaveAttribute("data-inspa-src", "src/qa/Twins.tsx:5:7", { timeout: 30_000 });
    const two = await select(item("two"));
    writeFileSync(twins, `// a line added at the top\n${TWINS}`); // 5:7 is "one" now, with the same opening tag
    // The held token is of the text from before: refused at once, and later.
    for (const wait of [0, 400, 2500]) {
      await page.waitForTimeout(wait);
      const edit = await post("/api/text-edit", { src: tokenOf(two, two.src), text: "CHANGED" });
      expect([wait, edit.status, edit.body.reason, edit.body.why]).toEqual([wait, 409, "stale-source", "rev"]);
    }
    expect(source()).toBe(`// a line added at the top\n${TWINS}`);
    // Through the editor, which now holds what the page says after the hot update: two is the one that changes.
    await expect(item("two")).toHaveAttribute("data-inspa-src", "src/qa/Twins.tsx:6:7", { timeout: 30_000 });
    await retype(item("two"), "middle");
    await expect.poll(source, { timeout: 30_000 }).toContain(`${LI}middle</li>`);
    expect(source()).toContain(`${LI}one</li>`);
    expect(source()).toContain(`${LI}three</li>`);
  });

  await test.step("Undo after a refused edit takes back the last edit that was made, and nothing else", async () => {
    const before = source();
    const stale = await post("/api/text-edit", { src: "src/qa/Twins.tsx:5:7", text: "REFUSED" });
    expect(stale.status).toBe(409);
    expect(source()).toBe(before);
    // The editor's own edit above may still be finishing (its step is being recorded): Undo answers "busy" until then.
    let undone = await post("/api/undo", {});
    for (let i = 0; i < 40 && undone.status === 409 && undone.body.reason === "busy"; i++) {
      await page.waitForTimeout(500);
      undone = await post("/api/undo", {});
    }
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    await expect.poll(source, { timeout: 30_000 }).toContain(`${LI}two</li>`); // "middle" is "two" again
    expect(source()).toContain(`${LI}one</li>`);
    expect(source()).toContain(`${LI}three</li>`);
    expect(source()).not.toContain("REFUSED");
  });
});
