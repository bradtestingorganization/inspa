// Playwright project `selection-agent-loop` (derived from this file, see e2e/projects.mjs): #1586, with and without the build plugin: a selected element that an agent edits (the preview hot-updates) stays get_selection's answer; a hot update that fails makes it stale; starts `inspa` itself
//
// E2E for #1586 (QA on PR #1755): the shared selection is held to the text of its file the page drew it
// from, and must follow the page when the page follows the file. The coding agent's loop:
// select the page title in the editor → get_selection → the agent edits that element in its file (a class,
// its text, a line below it) → the preview hot-updates and shows it → get_selection again answers the same
// element, with the new source. And a save that does not compile (two lines at the top and a syntax error:
// the page stays as it was) is never answered as the selection. Once on the demo as it is (build plugin), once
// on a copy whose vite.config has the plugin taken out (the runtime lookup through the local proxy).
//
// Runs against throwaway copies of examples/ledgerly (examples/.e2e-selection-loop-<random>/, gitignored).
import type { ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { tool as getSelection } from "../packages/cli/src/mcp/tools/selection";
import { expectInApp, git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const FILE = "src/layout/PageHeader.tsx";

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

/** What get_selection answers, parsed (its plain-text hints as `{ hint }`). */
async function selection(root: string): Promise<Record<string, unknown>> {
  const text = ((await getSelection.run({}, { root })).content[0] as { text: string }).text;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { hint: text };
  }
}

async function agentLoop(page: Page, plugin: boolean): Promise<void> {
  const tmp = makeDemoCopy(".e2e-selection-loop-");
  let inspa: ChildProcess | undefined;
  try {
    if (!plugin) {
      const config = join(tmp, "vite.config.ts");
      writeFileSync(config, withoutPlugin(readFileSync(config, "utf8")));
      git(tmp, "commit", "-qam", "no Inspa plugin", "--no-gpg-sign");
    }
    seedWorkspace(tmp);
    const started = await startInspa(tmp);
    inspa = started.child;
    const file = join(tmp, FILE);
    const lines = readFileSync(file, "utf8").split("\n");
    const at = lines.findIndex((line) => line.includes("<h1 "));
    const src = `${FILE}:${at + 1}:${lines[at]!.indexOf("<h1") + 1}`;

    const title = page.frameLocator('iframe[title="Your app"]').locator("h1.page-header__title");
    await page.goto(new URL("/?view=editor", started.url).toString());
    await expectInApp(page, async () => {
      await expect(title).toBeVisible({ timeout: 30_000 });
    });
    await expect(async () => {
      await title.click();
      expect(await selection(tmp)).toMatchObject({ src, file: FILE });
    }).toPass({ timeout: 30_000 });

    // The agent edits the element it was given; the preview shows each edit; the selection is still that element.
    const edits: { name: string; edit: (text: string) => string; shown: () => Promise<void>; source: string }[] = [
      {
        name: "a class on the element",
        edit: (text) => text.replace(`className="page-header__title"`, `className="page-header__title hero"`),
        shown: () => expect(title).toHaveClass(/hero/, { timeout: 20_000 }),
        source: "page-header__title hero",
      },
      {
        name: "its text",
        edit: (text) => text.replace("{title}</h1>", "{title}!</h1>"),
        shown: () => expect(title).toHaveText(/!$/, { timeout: 20_000 }),
        source: "{title}!</h1>",
      },
      { name: "a line below it", edit: (text) => `${text}// the end\n`, shown: async () => {}, source: "{title}!</h1>" },
    ];
    for (const step of edits) {
      writeFileSync(file, step.edit(readFileSync(file, "utf8")));
      await step.shown();
      await expect
        .poll(async () => {
          const got = await selection(tmp);
          return got.src === src && String(got.surroundingSource).includes(step.source) ? "current" : JSON.stringify(got).slice(0, 300);
        }, { timeout: 10_000, message: `${plugin ? "plugin" : "zero-config"}: after ${step.name}` })
        .toBe("current");
    }

    // A save the page cannot apply: the element's location is other code now, and nobody is told it is the selection.
    writeFileSync(file, `// one\n// two\n${readFileSync(file, "utf8").replace("</h1>", "</h1")}`);
    await expect
      .poll(async () => {
        const got = await selection(tmp);
        return got.stale === true || /Nothing is selected/.test(String(got.hint)) ? "refused" : JSON.stringify(got).slice(0, 300);
      }, { timeout: 10_000 })
      .toBe("refused");
    const after = await selection(tmp);
    expect(after.src).toBeUndefined();
    expect(after.surroundingSource).toBeUndefined();
  } finally {
    if (inspa) await killTree(inspa);
    await removeDir(tmp);
  }
}

test("with the build plugin: the agent's edits the preview shows keep the selection; a failed hot update does not", async ({ page }) => {
  test.setTimeout(180_000);
  await agentLoop(page, true);
});

test("without the build plugin (runtime lookup): the same", async ({ page }) => {
  test.setTimeout(180_000);
  await agentLoop(page, false);
});
