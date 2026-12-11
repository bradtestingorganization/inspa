// Unit tests of the real-world apps' prompt stage (#1610): lib/real-world-prompt.mjs. No browser, no inspa and no
// network: the process and the browser driver are faked; the checkout is a temp folder.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { validateCanvas } from "./compat/lib/real-world-canvas.mjs";
import {
  changedSources,
  FAKE_OPEN_LINE,
  judgePrompts,
  OPEN_PROMPT,
  promptBug,
  promptCell,
  promptTargets,
  restoreSources,
  runPrompts,
  snapshotSources,
} from "./compat/lib/real-world-prompt.mjs";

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
  "src/components/Counter.tsx":
    "export function Counter() { return <button>+</button>; }\n",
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
    expect(
      promptTargets(
        app({ canvas: canvas({ prompt: { page: "src/pages/index.astro" } }) }),
      ).openFile,
    ).toBe("src/pages/index.astro");
  });
  it("validateCanvas accepts prompt.page and refuses a bad one", () => {
    expect(
      validateCanvas(
        canvas({ prompt: { page: "src/pages/index.astro" } }),
        'apps["demo"]',
      ),
    ).toEqual([]);
    expect(
      validateCanvas(canvas({ prompt: { page: "../x.tsx" } }), 'apps["demo"]'),
    ).toEqual([
      `apps["demo"].canvas.prompt.page must be the screen's page file in the app's folder`,
    ]);
    expect(
      validateCanvas(canvas({ prompt: { file: "a.tsx" } }), 'apps["demo"]')[0],
    ).toMatch(/prompt: unknown key "file"/);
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
    expect(promptBug(app(), v)).toBeNull();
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
    expect(judgePrompts(seen, TARGETS).open.error).toBe(
      "landed in src/layouts/Layout.tsx, not src/Page.tsx",
    );
    seen.open.changedFiles = ["src/Page.tsx", "src/layouts/Layout.tsx"];
    expect(judgePrompts(seen, TARGETS).open.error).toBe(
      "also changed src/layouts/Layout.tsx (expected only src/Page.tsx)",
    );
  });
  it("is red when the frame does not show the edit or ⌘Z did not revert", () => {
    let seen = good();
    seen.selected.shownInFrame = false;
    expect(judgePrompts(seen, TARGETS).selected.error).toMatch(
      /frame does not show the edit/,
    );
    seen = good();
    seen.selected.undoneFiles = ["src/Page.tsx"];
    expect(judgePrompts(seen, TARGETS).selected.error).toBe(
      "⌘Z left src/Page.tsx changed",
    );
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

describe("promptBug", () => {
  it("files one engine bug per red app, titled like the app's other bugs so a second red comments instead of duplicating", () => {
    const seen = good();
    seen.selected.changedFiles = ["src/App.tsx"];
    const bug = promptBug(app(), judgePrompts(seen, TARGETS));
    expect(bug).toEqual({
      app: "demo",
      lane: "engine",
      kind: "product",
      stage: "prompt",
      title: "compat real-world: demo failing on main",
      row: "| demo | prompt | selected **fail**: landed in src/App.tsx, not src/Page.tsx; nothing selected pass |",
    });
    // Same red twice: the same title, so the filer's lookup finds the open issue.
    expect(promptBug(app(), judgePrompts(seen, TARGETS)).title).toBe(bug.title);
  });
});

describe("snapshots", () => {
  it("sees changed, new and removed app files (astro included), skips node_modules and Inspa's own files, and restores them", () => {
    const dir = fresh(FILES);
    const before = snapshotSources(dir);
    expect([...before.keys()].sort()).toEqual([
      "src/components/Counter.tsx",
      "src/layouts/Layout.astro",
      "src/pages/index.astro",
    ]);
    writeFileSync(
      join(dir, "src/pages/index.astro"),
      FILES["src/pages/index.astro"] + FAKE_OPEN_LINE + OPEN_PROMPT + "\n",
    );
    writeFileSync(join(dir, "src/New.tsx"), "x\n");
    rmSync(join(dir, "src/layouts/Layout.astro"));
    mkdirSync(join(dir, ".inspa"), { recursive: true });
    writeFileSync(join(dir, ".inspa/state.json"), "{}");
    expect(changedSources(before, snapshotSources(dir))).toEqual([
      "src/New.tsx",
      "src/layouts/Layout.astro",
      "src/pages/index.astro",
    ]);
    restoreSources(dir, before);
    expect(changedSources(before, snapshotSources(dir))).toEqual([]);
    expect(existsSync(join(dir, "src/New.tsx"))).toBe(false);
    expect(readFileSync(join(dir, "src/layouts/Layout.astro"), "utf8")).toBe(
      FILES["src/layouts/Layout.astro"],
    );
  });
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
      writeFileSync(
        join(appDir, "src/pages/index.astro"),
        FILES["src/pages/index.astro"] + FAKE_OPEN_LINE + OPEN_PROMPT + "\n",
      );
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
    expect(r.bug).toBeNull();
    // The checkout is put back for the next run.
    expect(readFileSync(join(dir, "src/pages/index.astro"), "utf8")).toBe(
      FILES["src/pages/index.astro"],
    );
  });

  it("a planted wrong-file open run turns the app red with one bug, and the checkout is still restored", async () => {
    const dir = fresh(FILES);
    const drive = async ({ appDir }) => {
      writeFileSync(
        join(appDir, "src/layouts/Layout.astro"),
        "<slot />\n" + FAKE_OPEN_LINE + OPEN_PROMPT + "\n",
      );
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
    expect(r.open.error).toBe(
      "landed in src/layouts/Layout.astro, not src/pages/index.astro",
    );
    expect(r.bug).toMatchObject({
      app: "demo",
      lane: "engine",
      stage: "prompt",
    });
    expect(readFileSync(join(dir, "src/layouts/Layout.astro"), "utf8")).toBe(
      FILES["src/layouts/Layout.astro"],
    );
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
    expect(readFileSync(join(dir, "src/components/Counter.tsx"), "utf8")).toBe(
      FILES["src/components/Counter.tsx"],
    );
  });
});
