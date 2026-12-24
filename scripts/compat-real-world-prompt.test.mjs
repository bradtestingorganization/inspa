// Unit tests of the real-world apps' prompt stage (#1610): lib/real-world-prompt.mjs. No browser, no inspa and no
// network: the process and the browser driver are faked; the checkout is a temp folder.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { validateCanvas } from "./compat/lib/real-world-canvas.mjs";
import { failureKind, realWorldBugs, renderRealWorldReport } from "./compat/lib/real-world-run.mjs";
import {
  changedSources,
  FAKE_OPEN_LINE,
  judgePrompts,
  OPEN_PROMPT,
  promptCell,
  promptTargets,
  restoreSources,
  runPrompts,
  snapshotSources,
  uncarriedFiles,
} from "./compat/lib/real-world-prompt.mjs";
import { notIgnored } from "./compat/lib/measure.mjs";

const tmp = mkdtempSync(join(tmpdir(), "compat-real-world-prompt-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (files = {}) => {
  const dir = join(tmp, `d${n++}`);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};

// astro's shape: the edit element lives in an island component, the screen's page is the .astro file.
const canvas = (over = {}) => ({
  route: "/",
  elements: [
    {
      id: "add",
      selector: 'button:text-is("+")',
      source: "src/components/Counter.tsx:20:5",
    },
  ],
  edit: { element: "add", text: "Add one", file: "src/components/Counter.tsx" },
  ...over,
});
const app = (over = {}) => ({ name: "demo", canvas: canvas(), ...over });
const FILES = {
  "src/components/Counter.tsx": "export function Counter() { return <button>+</button>; }\n",
  "src/pages/index.astro": "---\n---\n<h1>Hi</h1>\n",
  "src/layouts/Layout.astro": "<slot />\n",
  "node_modules/x/index.js": "module.exports = 1;\n",
};
const TARGETS = {
  route: "/",
  selector: "h1",
  selectedFile: "src/Page.tsx",
  openFile: "src/Page.tsx",
};
const good = () => ({
  selected: {
    error: null,
    changedFiles: ["src/Page.tsx"],
    shownInFrame: true,
    undoneFiles: [],
  },
  open: { error: null, changedFiles: ["src/Page.tsx"] },
});

describe("promptTargets", () => {
  it("expects the selected prompt in the element's source file and the open prompt in edit.file by default", () => {
    expect(promptTargets(app())).toEqual({
      route: "/",
      selector: 'button:text-is("+")',
      selectedFile: "src/components/Counter.tsx",
      openFile: "src/components/Counter.tsx",
    });
  });
  it("uses canvas.prompt.page for the open prompt when the entry names the screen's page", () => {
    expect(promptTargets(app({ canvas: canvas({ prompt: { page: "src/pages/index.astro" } }) })).openFile).toBe("src/pages/index.astro");
  });
  it("validateCanvas accepts prompt.page and refuses a bad one", () => {
    expect(validateCanvas(canvas({ prompt: { page: "src/pages/index.astro" } }), 'apps["demo"]')).toEqual([]);
    expect(validateCanvas(canvas({ prompt: { page: "../x.tsx" } }), 'apps["demo"]')).toEqual([
      `apps["demo"].canvas.prompt.page must be the screen's page file in the app's folder`,
    ]);
    expect(validateCanvas(canvas({ prompt: { file: "a.tsx" } }), 'apps["demo"]')[0]).toMatch(/prompt: unknown key "file"/);
  });
});

describe("judgePrompts", () => {
  it("passes when each prompt changed only its file, showed in the frame, and ⌘Z reverted", () => {
    const v = judgePrompts(good(), TARGETS);
    expect(v).toEqual({
      ok: true,
      selected: { ok: true, error: null },
      open: { ok: true, error: null },
    });
    expect(promptCell(v)).toBe("selected pass; nothing selected pass");
  });
  it("a planted failure, the selected prompt landing in the wrong file, turns the app red", () => {
    const seen = good();
    seen.selected.changedFiles = ["src/App.tsx"];
    const v = judgePrompts(seen, TARGETS);
    expect(v.ok).toBe(false);
    expect(v.selected.error).toBe("landed in src/App.tsx, not src/Page.tsx");
    expect(v.open.ok).toBe(true);
  });
  it("an open run that landed in the shell, not the screen's page, is red", () => {
    const seen = good();
    seen.open.changedFiles = ["src/layouts/Layout.tsx"];
    expect(judgePrompts(seen, TARGETS).open.error).toBe("landed in src/layouts/Layout.tsx, not src/Page.tsx");
    seen.open.changedFiles = ["src/Page.tsx", "src/layouts/Layout.tsx"];
    expect(judgePrompts(seen, TARGETS).open.error).toBe("also changed src/layouts/Layout.tsx (expected only src/Page.tsx)");
  });
  it("is red when the frame does not show the edit or ⌘Z did not revert", () => {
    let seen = good();
    seen.selected.shownInFrame = false;
    expect(judgePrompts(seen, TARGETS).selected.error).toMatch(/frame does not show the edit/);
    seen = good();
    seen.selected.undoneFiles = ["src/Page.tsx"];
    expect(judgePrompts(seen, TARGETS).selected.error).toBe("⌘Z left src/Page.tsx changed");
  });
  it("is red with the driver's error, when no file changed, or when a prompt never ran", () => {
    const seen = good();
    seen.selected = { error: "the run failed: busy" };
    seen.open.changedFiles = [];
    const v = judgePrompts(seen, TARGETS);
    expect(v.selected.error).toBe("the run failed: busy");
    expect(v.open.error).toBe("changed no file");
    expect(judgePrompts({}, TARGETS).selected.error).toBe("did not run");
  });
});

// What matrix.mjs keeps for an app whose canvas passed and whose prompts ran (record.prompts).
const record = (verdict, over = {}) => ({
  name: "demo",
  framework: "astro-react",
  sha: "0123456789abcdef",
  ok: verdict.ok,
  error: verdict.ok ? null : `prompt: ${promptCell(verdict)}`,
  checkout: { ok: true },
  install: { ok: true, cached: true },
  dev: { ok: true, readyMs: 1200 },
  routes: [{ route: "/", ok: true, status: 200 }],
  canvas: { ok: true, sources: { exact: 1, total: 1 } },
  prompts: { ok: verdict.ok, selected: verdict.selected, open: verdict.open },
  ...over,
});

describe("a red prompt in the nightly report and bugs", () => {
  it("is a product failure at stage prompt, never infra (so never retried), owned by the engine lane", () => {
    const seen = good();
    seen.selected.changedFiles = ["src/App.tsx"];
    const r = record(judgePrompts(seen, TARGETS));
    expect(failureKind(r)).toEqual({ kind: "product", stage: "prompt" });
    const bugs = realWorldBugs([r]);
    expect(bugs).toHaveLength(1);
    expect(bugs[0]).toMatchObject({
      app: "demo",
      lane: "engine",
      kind: "product",
      stage: "prompt",
      title: "compat real-world: demo failing on main",
    });
    expect(bugs[0].row).toContain("selected **fail**: landed in src/App.tsx, not src/Page.tsx; nothing selected pass");
  });
  it("files one bug per app however many stages failed, under the title a still-red app is found by", () => {
    const seen = good();
    seen.selected.changedFiles = ["src/App.tsx"];
    seen.open.changedFiles = ["src/layouts/Layout.tsx"];
    const red = record(judgePrompts(seen, TARGETS));
    const bugs = realWorldBugs([red, record(judgePrompts(good(), TARGETS), { name: "other" })]);
    expect(bugs.map((b) => b.title)).toEqual(["compat real-world: demo failing on main"]);
    // Same red the next night: the same title, so the filer comments on the open issue.
    expect(realWorldBugs([red])[0].title).toBe(bugs[0].title);
  });
  it("puts a Prompts column next to the canvas's direct edit, and a total of prompts that landed", () => {
    const seen = good();
    seen.open.changedFiles = ["src/layouts/Layout.tsx"];
    const report = renderRealWorldReport([
      record(judgePrompts(good(), TARGETS)),
      record(judgePrompts(seen, TARGETS), { name: "red" }),
      record(judgePrompts(good(), TARGETS), { name: "no-canvas", canvas: null, prompts: null }),
    ]);
    expect(report).toContain("| Routes | Canvas | Prompts | Outcome |");
    expect(report).toContain("Prompts: 3/4 landed in the expected file across 2 app(s)");
    expect(report).toContain("| pass (1/1 exact) | selected pass; nothing selected pass | pass |");
    expect(report).toContain("| selected pass; nothing selected **fail**: landed in src/layouts/Layout.tsx, not src/Page.tsx | **fail** (product, prompt):");
    expect(report).toMatch(/\| no-canvas \|.*\| - \| - \| pass \|/);
  });
});

describe("snapshots", () => {
  it("sees changed, new and removed app files (astro included), skips node_modules and Inspa's own files, and restores them", () => {
    const dir = fresh(FILES);
    const before = snapshotSources(dir);
    expect([...before.keys()].sort()).toEqual(["src/components/Counter.tsx", "src/layouts/Layout.astro", "src/pages/index.astro"]);
    writeFileSync(join(dir, "src/pages/index.astro"), FILES["src/pages/index.astro"] + FAKE_OPEN_LINE + OPEN_PROMPT + "\n");
    writeFileSync(join(dir, "src/New.tsx"), "x\n");
    rmSync(join(dir, "src/layouts/Layout.astro"));
    mkdirSync(join(dir, ".inspa"), { recursive: true });
    writeFileSync(join(dir, ".inspa/state.json"), "{}");
    expect(changedSources(before, snapshotSources(dir))).toEqual(["src/New.tsx", "src/layouts/Layout.astro", "src/pages/index.astro"]);
    restoreSources(dir, before);
    expect(changedSources(before, snapshotSources(dir))).toEqual([]);
    expect(existsSync(join(dir, "src/New.tsx"))).toBe(false);
    expect(readFileSync(join(dir, "src/layouts/Layout.astro"), "utf8")).toBe(FILES["src/layouts/Layout.astro"]);
  });
});

it("files git does not carry are named, and stay when the rest is put back", () => {
  const dir = fresh({ "src/a.ts": "a", ".gitignore": "built.json\n" });
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd: dir });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "app", "--no-gpg-sign");
  const before = snapshotSources(dir);
  for (const file of ["built.json", "notes.json", "src/a.ts"]) writeFileSync(join(dir, file), "new");
  const uncarried = uncarriedFiles(dir);
  expect([...uncarried].sort()).toEqual(["built.json", "notes.json"]);
  expect(notIgnored(dir, ["built.json", "notes.json", "src/a.ts"])).toEqual(["notes.json", "src/a.ts"]);
  restoreSources(dir, before, uncarried);
  expect(readFileSync(join(dir, "src/a.ts"), "utf8")).toBe("a");
  expect(existsSync(join(dir, "built.json"))).toBe(true);
});

describe("runPrompts", () => {
  const a = app({
    canvas: canvas({ prompt: { page: "src/pages/index.astro" } }),
  });
  const child = { pid: 1 };
  const start = vi.fn(async () => ({ url: "http://127.0.0.1:5000", child }));

  it("starts inspa on the dev server through the proxy, judges what the driver saw, and stops it", async () => {
    const dir = fresh(FILES);
    const stop = vi.fn(async () => {});
    const drive = vi.fn(async ({ appDir }) => {
      // What the fake agent does: the selected edit lands (and is undone), the open run's line lands in the page.
      writeFileSync(join(appDir, "src/pages/index.astro"), FILES["src/pages/index.astro"] + FAKE_OPEN_LINE + OPEN_PROMPT + "\n");
      return {
        selected: {
          error: null,
          changedFiles: ["src/components/Counter.tsx"],
          shownInFrame: true,
          undoneFiles: [],
        },
        open: { error: null, changedFiles: ["src/pages/index.astro"] },
      };
    });
    const r = await runPrompts(a, dir, "http://localhost:4321", {
      start,
      stop,
      drive,
    });
    expect(start).toHaveBeenCalledWith(
      dir,
      expect.objectContaining({
        args: ["--url", "http://localhost:4321", "--proxy"],
      }),
    );
    expect(drive.mock.calls[0][0]).toMatchObject({
      url: "http://127.0.0.1:5000",
      targets: { openFile: "src/pages/index.astro" },
    });
    expect(stop).toHaveBeenCalledWith(child);
    expect(r.ok).toBe(true);
    // The checkout is put back for the next run.
    expect(readFileSync(join(dir, "src/pages/index.astro"), "utf8")).toBe(FILES["src/pages/index.astro"]);
  });

  it("starts inspa on an html-css app with no --url, as the canvas stage does (#1523)", async () => {
    const dir = fresh({ "index.html": "<h1>Hi</h1>\n" });
    const html = app({
      framework: "html-css",
      canvas: canvas({ elements: [{ id: "hero", selector: "h1", source: "index.html:1:1" }], edit: { element: "hero", text: "Yo", file: "index.html" } }),
    });
    const begin = vi.fn(async () => ({ url: "http://127.0.0.1:5001", child }));
    await runPrompts(html, dir, "http://127.0.0.1:8080", {
      start: begin,
      stop: async () => {},
      drive: async () => ({ selected: { error: "x" }, open: { error: "x" } }),
    });
    expect(begin).toHaveBeenCalledWith(dir, expect.objectContaining({ args: [] }));
  });

  it("a planted wrong-file open run turns the app red, and the checkout is still restored", async () => {
    const dir = fresh(FILES);
    const drive = async ({ appDir }) => {
      writeFileSync(join(appDir, "src/layouts/Layout.astro"), "<slot />\n" + FAKE_OPEN_LINE + OPEN_PROMPT + "\n");
      return {
        selected: {
          error: null,
          changedFiles: ["src/components/Counter.tsx"],
          shownInFrame: true,
          undoneFiles: [],
        },
        open: { error: null, changedFiles: ["src/layouts/Layout.astro"] },
      };
    };
    const r = await runPrompts(a, dir, "http://localhost:4321", {
      start,
      stop: async () => {},
      drive,
    });
    expect(r.ok).toBe(false);
    expect(r.open.error).toBe("landed in src/layouts/Layout.astro, not src/pages/index.astro");
    expect(readFileSync(join(dir, "src/layouts/Layout.astro"), "utf8")).toBe(FILES["src/layouts/Layout.astro"]);
  });

  it("never throws: inspa failing to start or the driver throwing is a red row, and the checkout is restored", async () => {
    const dir = fresh(FILES);
    const noStart = async () => {
      const err = new Error("inspa did not answer within 240s\nlog...");
      err.child = child;
      throw err;
    };
    const stop = vi.fn(async () => {});
    let r = await runPrompts(a, dir, "http://localhost:1", {
      start: noStart,
      stop,
      drive: vi.fn(),
    });
    expect(r.ok).toBe(false);
    expect(r.selected.error).toBe("inspa: inspa did not answer within 240s");
    expect(stop).toHaveBeenCalledWith(child);

    const boom = async ({ appDir }) => {
      writeFileSync(join(appDir, "src/components/Counter.tsx"), "broken");
      throw new Error("browser crashed");
    };
    r = await runPrompts(a, dir, "http://localhost:1", {
      start,
      stop,
      drive: boom,
    });
    expect(r.open.error).toBe("inspa: browser crashed");
    expect(readFileSync(join(dir, "src/components/Counter.tsx"), "utf8")).toBe(FILES["src/components/Counter.tsx"]);
  });
});

describe("failure text", () => {
  it("keeps the run card's reason on one line, without its title and buttons", async () => {
    const { failureText } = await import("./compat/lib/real-world-prompt.mjs");
    const card =
      "That didn't work.\nThis project runs without the Inspa build plugin, so an edit has to prove which element it means.\nNothing changed.\nFix it\nTry again\nSee error";
    expect(failureText(card)).toBe("This project runs without the Inspa build plugin, so an edit has to prove which element it means.");
  });
  it("cuts each prompt's reason short in the report cell so both prompts show", () => {
    const long = "x".repeat(200);
    const cell = promptCell({ ok: false, selected: { ok: false, error: long }, open: { ok: false, error: long } });
    expect(cell).toContain("; nothing selected **fail**: ");
    expect(cell.length).toBeLessThanOrEqual(160); // the report cuts a cell at 160
  });
});

describe("a refused prompt names the location (#1755)", () => {
  it("reads a 409 stale-source answer to POST /api/edit, and nothing else", async () => {
    const { editRefusal } = await import("./compat/lib/real-world-prompt.mjs");
    const body = { ok: false, reason: "stale-source", why: "no-token", at: "src/dashboard/DashboardPage.tsx:14:7", error: "This project runs..." };
    expect(editRefusal(409, body)).toEqual({ at: "src/dashboard/DashboardPage.tsx:14:7", why: "no-token" });
    expect(editRefusal(200, body)).toBeNull();
    expect(editRefusal(409, { ok: false, error: "busy" })).toBeNull();
    expect(editRefusal(409, null)).toBeNull();
  });
  it("puts the refused location in front of the run card's reason, so the report cell keeps it", async () => {
    const { withRefusal } = await import("./compat/lib/real-world-prompt.mjs");
    expect(withRefusal("the run failed: busy", null)).toBe("the run failed: busy");
    const error = withRefusal("the run failed: This project runs without the Inspa build plugin", { at: "src/A.tsx:3:5", why: "no-token" });
    expect(error).toBe("the prompt was refused 409 no-token at src/A.tsx:3:5 (the run failed: This project runs without the Inspa build plugin)");
    const cell = promptCell({ ok: false, selected: { ok: false, error }, open: { ok: true } });
    expect(cell).toContain("409 no-token at src/A.tsx");
  });
});
