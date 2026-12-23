/**
 * Unit tests for the FakeAgent (#975). It drives every e2e and most integration tests,
 * so each behaviour it has is pinned here: output files, events in order, determinism,
 * and the error paths. Self-contained: every test writes its own tiny project to a temp dir.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FAKE_DIRECTION_NAMES,
  FAKE_HOLD_TIMEOUT_MS,
  FAKE_PALETTE,
  FAKE_USAGE,
  FakeAgent,
  applyFakeEdit,
  camelProp,
  fakeEditFor,
  fakeHeadline,
  fakePlanFor,
  parseFakeBlocks,
  parseFakeStateStyles,
  parseFakeStyles,
  setFakeAttr,
  variantLetter,
} from "./fake.js";
import { AgentError } from "@inspa/agents";
import type { AgentEvent, EditTask } from "@inspa/agents";

const APP = `export function App() {
  return (
    <main className="app">
      <h1 className="title">Hello</h1>
      <p style={{ color: "red" }}>Body</p>
    </main>
  );
}
`;
const OTHER = `export function Other() {
  return <section id="other">Other</section>;
}
`;
const CSS = `.title {
  color: black;
}
`;
const BUTTON = `export interface ButtonProps {
  variant?: "primary" | "secondary";
}
export function Button(p: ButtonProps) {
  return <button className={\`btn btn--\${p.variant}\`} />;
}
`;
const BUTTON_CSS = `.btn--secondary {
  color: gray;
}
.btn--secondary:hover {
  color: black;
}
`;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-fake-"));
  const files: Record<string, string> = {
    "src/App.tsx": APP,
    "src/Other.tsx": OTHER,
    "src/app.css": CSS,
    "src/Button.tsx": BUTTON,
    "src/button.css": BUTTON_CSS,
  };
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), text, "utf8");
  }
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const read = (rel: string) => readFile(join(dir, rel), "utf8");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const task = (over: Partial<EditTask> = {}, line = 4, file = "src/App.tsx"): EditTask => ({
  prompt: "make it pop",
  context: { target: { file, line, component: "App" } },
  ...over,
});
async function run(t: EditTask, agent = new FakeAgent()) {
  const events: AgentEvent[] = [];
  const result = await agent.run(t, { cwd: dir, onEvent: (e) => events.push(e) });
  return { result, events };
}

describe("helpers", () => {
  it("variantLetter maps indexes to letters and rejects bad ones", () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(variantLetter)).toEqual(["a", "b", "z", "aa", "ab", "az", "ba", "zz", "aaa"]);
    expect(() => variantLetter(-1)).toThrow(/Bad variant index/);
    expect(() => variantLetter(1.5)).toThrow(/Bad variant index/);
  });

  it("fakeEditFor cycles the palette and shifts it on retries (#444)", () => {
    expect(fakeEditFor()).toEqual({ marker: "a", backgroundColor: `var(--inspa-fake-a, ${FAKE_PALETTE[0]})` });
    expect(fakeEditFor(5).backgroundColor).toBe(`var(--inspa-fake-f, ${FAKE_PALETTE[0]})`);
    expect(fakeEditFor(0, 2)).toEqual({ marker: "a", backgroundColor: `var(--inspa-fake-a-2, ${FAKE_PALETTE[1]})` });
    expect(fakeEditFor(4, 3).backgroundColor).toBe(`var(--inspa-fake-e-3, ${FAKE_PALETTE[1]})`);
    // A non-integer or < 2 attempt is a first attempt.
    expect(fakeEditFor(1, 1.5)).toEqual(fakeEditFor(1));
    expect(fakeEditFor(1, 0)).toEqual(fakeEditFor(1));
  });

  it("fakePlanFor names directions by index, numbering later cycles, and matches the edit", () => {
    const plan = fakePlanFor(7);
    expect(plan.map((d) => d.name)).toEqual([...FAKE_DIRECTION_NAMES, "Warm 2", "Cool 2"]);
    expect(plan[1]!.changes).toEqual([`background ${fakeEditFor(1).backgroundColor}`, 'mark the element data-inspa-edit="b"']);
    expect(fakePlanFor(0)).toEqual([]);
    expect(fakePlanFor(3)).toEqual(fakePlanFor(3));
  });

  it("camelProp converts kebab-case", () => {
    expect(camelProp("padding-left")).toBe("paddingLeft");
    expect(camelProp("border-top-left-radius")).toBe("borderTopLeftRadius");
    expect(camelProp("color")).toBe("color");
  });

  it("parseFakeStyles reads `- prop: value` lines, dropping token notes and quoted values", () => {
    const prompt = [
      "Make it roomier",
      "- padding-left: var(--space-5) (token --space-5)",
      "  - font-size: 18px (off-system)",
      '- content: "nope"',
      "- :hover color: red",
      "not a style: line",
    ].join("\r\n");
    expect(parseFakeStyles(prompt)).toEqual([
      ["paddingLeft", "var(--space-5)"],
      ["fontSize", "18px"],
    ]);
  });

  it("parseFakeBlocks keys per-element lines by file:line (#403)", () => {
    const prompt = [
      "Snap all",
      "<h1> at src/App.tsx:4:7 (title):",
      "- margin: var(--space-2) (token --space-2)",
      "<p> at src/App.tsx:5:",
      "- padding: 4px",
      "- color: blue",
      "",
      "<span> at src/App.tsx:9:",
      "Unrelated sentence",
      "- gap: 1px",
    ].join("\n");
    const blocks = parseFakeBlocks(prompt);
    expect([...blocks.keys()]).toEqual(["src/App.tsx:4", "src/App.tsx:5"]);
    expect(blocks.get("src/App.tsx:4")).toEqual([["margin", "var(--space-2)"]]);
    expect(blocks.get("src/App.tsx:5")).toEqual([
      ["padding", "4px"],
      ["color", "blue"],
    ]);
  });

  it("parseFakeStateStyles groups state lines and their rule (#265)", () => {
    const prompt = [
      "- :hover background-color: var(--x) (token --x)",
      "- :focus-visible outline: 2px solid blue",
      "- :hover rule: .title in src/app.css",
      "- :hover color: red",
      "- :active content: {bad}",
      "- :disabled rule: .x in src/app.css",
    ].join("\n");
    expect(parseFakeStateStyles(prompt)).toEqual([
      {
        state: "hover",
        styles: [
          ["background-color", "var(--x)"],
          ["color", "red"],
        ],
        rule: { selector: ".title", file: "src/app.css" },
      },
      { state: "focus-visible", styles: [["outline", "2px solid blue"]] },
    ]);
  });

  it("fakeHeadline prefixes the direction and counts extra targets (#334)", () => {
    expect(fakeHeadline(task(), "New thing")).toBe("New thing");
    expect(fakeHeadline(task({ direction: { name: "Warm", changes: [] } }), "New thing")).toBe("Warm: new thing");
    const multi = task();
    multi.context.also = [{ target: { file: "src/App.tsx", line: 5 } }, { target: { file: "src/App.tsx", line: 3 } }];
    expect(fakeHeadline(multi, "New thing")).toBe("New thing (+2 more)");
  });

  it("FAKE_USAGE is frozen", () => {
    expect(Object.isFrozen(FAKE_USAGE)).toBe(true);
    expect(FAKE_USAGE).toEqual({ provider: "fake", model: "fake", inputTokens: 100, outputTokens: 20, costUsd: 0.001 });
  });
});

describe("applyFakeEdit", () => {
  it("adds the marker and a background right after the tag name", () => {
    const r = applyFakeEdit(APP, { line: 4 });
    expect(r.tag).toBe("h1");
    expect(r.source).toContain(`<h1 data-inspa-edit="a" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)" }} className="title">`);
    expect(r.entries).toEqual([["backgroundColor", "var(--inspa-fake-a, #fde68a)"]]);
  });

  it("keeps an existing style object by spreading it", () => {
    const r = applyFakeEdit(APP, { line: 5 }, 1);
    expect(r.source).toContain(`<p data-inspa-edit="b" style={{ ...({ color: "red" }), backgroundColor: "var(--inspa-fake-b, #bfdbfe)" }}>`);
  });

  it("re-applying replaces the previous fake edit instead of stacking it", () => {
    const once = applyFakeEdit(APP, { line: 5 }, 0).source;
    const twice = applyFakeEdit(once, { line: 5 }, 2).source;
    expect(twice).toBe(applyFakeEdit(APP, { line: 5 }, 2).source);
    expect(twice.match(/data-inspa-edit/g)).toHaveLength(1);
  });

  it("merges design styles into an earlier fake edit; a shorthand drops its longhands", () => {
    const a = applyFakeEdit(APP, { line: 4 }, 0, [
      ["paddingLeft", "1px"],
      ["color", "red"],
    ]).source;
    const b = applyFakeEdit(a, { line: 4 }, 0, [["padding", "2px"]]);
    expect(b.entries).toEqual([
      ["color", "red"],
      ["padding", "2px"],
    ]);
    expect(b.source).toContain(`style={{ color: "red", padding: "2px" }}`);
  });

  it("honours the column, and handles self-closing tags, spreads and braces", () => {
    const src = `const x = <a href="/">a</a><b {...rest} title={"}"} />;\n`;
    const r = applyFakeEdit(src, { line: 1, column: 18 });
    expect(r.tag).toBe("b");
    expect(r.source).toBe(
      `const x = <a href="/">a</a><b data-inspa-edit="a" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)" }} {...rest} title={"}"} />;\n`,
    );
  });

  it("throws when there is no tag on the line, or the line is past the end", () => {
    expect(() => applyFakeEdit(APP, { line: 1 })).toThrow(/No JSX opening tag found on line 1/);
    expect(() => applyFakeEdit(APP, { line: 99 })).toThrow(/past the end/);
    expect(() => applyFakeEdit(`<div title=abc>\n`, { line: 1 })).toThrow(/Unsupported value for attribute title/);
    expect(() => applyFakeEdit(`<div title="abc\n`, { line: 1 })).toThrow(/Unterminated string/);
  });
});

describe("setFakeAttr (#296)", () => {
  it("adds, then replaces, an attribute and escapes quotes", () => {
    const once = setFakeAttr(APP, { line: 4 }, "data-inspa-asset", "a.svg");
    expect(once).toContain(`<h1 data-inspa-asset="a.svg" className="title">`);
    const twice = setFakeAttr(once, { line: 4 }, "data-inspa-asset", 'b"c.svg');
    expect(twice).toContain(`<h1 data-inspa-asset="b&quot;c.svg" className="title">`);
  });
});

describe("FakeAgent.run", () => {
  it("edits the target, emits status → file-changed → status, and reports usage", async () => {
    const { result, events } = await run(task());
    expect(await read("src/App.tsx")).toBe(applyFakeEdit(APP, { line: 4 }).source);
    expect(result.changedFiles).toEqual(["src/App.tsx"]);
    expect(result.summary).toBe(`FakeAgent set data-inspa-edit="a" and backgroundColor var(--inspa-fake-a, #fde68a) on <h1> at src/App.tsx:4`);
    expect(result.headline).toBe("New background colour on the selected element");
    expect(result.usage).toEqual(FAKE_USAGE);
    expect(result.usage).not.toBe(FAKE_USAGE);
    expect(events).toEqual([
      { type: "status", message: "FakeAgent: editing src/App.tsx:4" },
      { type: "file-changed", message: "Edited src/App.tsx", file: "src/App.tsx" },
      { type: "status", message: result.summary },
    ]);
  });

  it("is deterministic: the same task twice gives the same files, result and events", async () => {
    const t = task({ variant: 2, direction: { name: "Fresh", changes: [] } });
    const first = await run(t);
    const after1 = await read("src/App.tsx");
    await writeFile(join(dir, "src/App.tsx"), APP, "utf8");
    const second = await run(t);
    expect(await read("src/App.tsx")).toBe(after1);
    expect(second.result).toEqual(first.result);
    expect(second.events).toEqual(first.events);
    expect(first.result.summary.startsWith("Fresh: ")).toBe(true);
    expect(first.result.headline).toBe("Fresh: new background colour on the selected element");
  });

  it("each variant writes its own letter and colour", async () => {
    for (let v = 0; v < 3; v++) {
      await writeFile(join(dir, "src/App.tsx"), APP, "utf8");
      await run(task({ variant: v }));
      expect(await read("src/App.tsx")).toContain(`data-inspa-edit="${variantLetter(v)}"`);
      expect(await read("src/App.tsx")).toContain(fakeEditFor(v).backgroundColor);
    }
  });

  it("design style lines are written instead of a background", async () => {
    const { result } = await run(task({ prompt: "Roomier\n- padding-left: var(--space-5) (token --space-5)" }));
    expect(await read("src/App.tsx")).toContain(`<h1 data-inspa-edit="a" style={{ paddingLeft: "var(--space-5)" }}`);
    expect(result.summary).toContain("and style paddingLeft var(--space-5) on <h1>");
    expect(result.headline).toBe("Restyled the selected element");
  });

  it("reports attempt, basedOn, history, images and asset in the summary", async () => {
    const { result, events } = await run(
      task({
        attempt: 2,
        basedOn: { letter: "b" },
        history: [{ prompt: "x", summary: "y" }] as EditTask["history"],
        images: [
          { mediaType: "image/png", data: "" },
          { mediaType: "image/png", data: "" },
        ] as EditTask["images"],
        asset: { path: "src/assets/icon.svg" } as EditTask["asset"],
      }),
    );
    expect(result.summary).toMatch(
      / \(attempt 2\) \(like option B\) \(with 1 earlier step\) \(with 2 reference images\) and data-inspa-asset="src\/assets\/icon.svg"$/,
    );
    const app = await read("src/App.tsx");
    expect(app).toContain(`data-inspa-asset="src/assets/icon.svg"`);
    expect(app).toContain("--inspa-fake-a-2");
    expect(events[1]).toEqual({ type: "status", message: "FakeAgent: received 2 images" });
  });

  it("multi-select edits every target, each file written once, bottom-up (#257)", async () => {
    const t = task();
    t.context.also = [{ target: { file: "src/App.tsx", line: 5 } }, { target: { file: "src/Other.tsx", line: 2 } }];
    const { result, events } = await run(t);
    const app = await read("src/App.tsx");
    expect(app.match(/data-inspa-edit="a"/g)).toHaveLength(2);
    expect(await read("src/Other.tsx")).toContain(`<section data-inspa-edit="a"`);
    expect(result.changedFiles).toEqual(["src/App.tsx", "src/Other.tsx"]);
    expect(result.summary).toContain("at src/App.tsx:4 and 2 more (src/App.tsx:5, src/Other.tsx:2)");
    expect(result.headline).toBe("New background colour on the selected element (+2 more)");
    expect(events.filter((e) => e.type === "file-changed").map((e) => e.message)).toEqual(["Edited src/App.tsx", "Edited src/Other.tsx"]);
  });

  it("changedFiles is sorted, like the real adapters (EditResult contract)", async () => {
    const t = task({}, 2, "src/Other.tsx");
    t.context.also = [{ target: { file: "src/App.tsx", line: 4 } }];
    const { result } = await run(t);
    expect(result.changedFiles).toEqual(["src/App.tsx", "src/Other.tsx"]);
  });

  it("gives each target its own block when every target has one (#403)", async () => {
    const t = task({
      prompt: ["Snap all", "<h1> at src/App.tsx:4:", "- margin: 1px", "<p> at src/App.tsx:5:", "- padding: 2px"].join("\n"),
    });
    t.context.also = [{ target: { file: "src/App.tsx", line: 5 } }];
    await run(t);
    const app = await read("src/App.tsx");
    expect(app).toContain(`<h1 data-inspa-edit="a" style={{ margin: "1px" }}`);
    expect(app).toContain(`<p data-inspa-edit="a" style={{ ...({ color: "red" }), padding: "2px" }}>`);
  });

  it("state lines go into the CSS rule, not the JSX (#265)", async () => {
    const { result, events } = await run(task({ prompt: "- :hover color: red\n- :hover rule: .title:hover in src/app.css" }));
    expect(await read("src/App.tsx")).toBe(APP);
    expect(await read("src/app.css")).toMatch(/\.title \{\s*color: black;\s*\}\s*\.title:hover\s*\{[^}]*color: red;/);
    expect(result.changedFiles).toEqual(["src/app.css"]);
    expect(result.summary).toBe("FakeAgent set color red in .title:hover (src/app.css)");
    expect(result.headline).toBe("New hover style");
    expect(events.map((e) => e.type)).toEqual(["status", "file-changed", "status"]);
  });

  it("@media lines go into that block of the stylesheet (#395)", async () => {
    const { result } = await run(task({ prompt: "- @media (max-width: 640px) padding: 4px\n- @media (max-width: 640px) rule: .title in src/app.css" }));
    expect(await read("src/app.css")).toMatch(/@media \(max-width: 640px\) \{\s*\.title \{\s*padding: 4px;/);
    expect(result.changedFiles).toEqual(["src/app.css"]);
    expect(result.headline).toBe("Restyled the selected element at (max-width: 640px)");
  });

  it("state lines plus style lines edit both the CSS and the JSX", async () => {
    const { result } = await run(task({ prompt: "- color: blue\n- :hover color: red\n- :hover rule: .title in src/app.css" }));
    expect(result.changedFiles).toEqual(["src/App.tsx", "src/app.css"]);
    expect(result.summary).toContain("; and color red in .title (src/app.css)");
  });

  it("Add variant adds the union member and copies the base rules (#455)", async () => {
    const prompt = [
      "Add a ghost variant",
      "- add-variant component: Button",
      "- add-variant file: src/Button.tsx",
      "- add-variant prop: variant",
      "- add-variant value: ghost",
      "- add-variant from: secondary",
      "- add-variant stylesheet: src/app.css",
      "- add-variant stylesheet: src/button.css",
    ].join("\n");
    const { result, events } = await run(task({ prompt }));
    expect(await read("src/Button.tsx")).toContain(`variant?: "primary" | "secondary" | "ghost";`);
    expect(await read("src/app.css")).toBe(CSS);
    const css = await read("src/button.css");
    expect(css).toContain(".btn--ghost {");
    expect(css).toContain(".btn--ghost:hover {");
    expect(result.changedFiles).toEqual(["src/Button.tsx", "src/button.css"]);
    expect(result.summary).toBe(`FakeAgent added variant="ghost" to <Button> in src/Button.tsx and copied the secondary styles in src/button.css`);
    expect(result.headline).toBe("New ghost variant of Button");
    expect(events.map((e) => e.type)).toEqual(["status", "file-changed", "file-changed", "status"]);
  });

  describe("errors", () => {
    it("Add variant without a union throws", async () => {
      const prompt = ["component: Other", "file: src/Other.tsx", "prop: tone", "value: x", "from: y"].map((l) => `- add-variant ${l}`).join("\n");
      await expect(run(task({ prompt }))).rejects.toThrow(/no string union for tone in src\/Other.tsx/);
    });

    it("a state line without a rule throws", async () => {
      await expect(run(task({ prompt: "- :hover color: red" }))).rejects.toThrow(/no CSS rule given for :hover/);
    });

    it("an @media line without a rule throws", async () => {
      await expect(run(task({ prompt: "- @media (max-width: 640px) padding: 4px" }))).rejects.toThrow(/no CSS rule given for @media/);
    });

    it("refuses files outside the project", async () => {
      await expect(run(task({}, 1, "../outside.tsx"))).rejects.toThrow(/outside the project/);
    });

    it("a missing file rejects with ENOENT", async () => {
      await expect(run(task({}, 1, "src/Nope.tsx"))).rejects.toThrow(/ENOENT/);
    });

    it("a line without a tag throws and leaves the file alone", async () => {
      await expect(run(task({}, 1))).rejects.toThrow(/No JSX opening tag/);
      expect(await read("src/App.tsx")).toBe(APP);
    });

    it("an already-aborted signal rejects with AbortError before any event or write", async () => {
      const ac = new AbortController();
      ac.abort();
      const events: AgentEvent[] = [];
      const err = await new FakeAgent().run(task(), { cwd: dir, signal: ac.signal, onEvent: (e) => events.push(e) }).catch((e: Error) => e);
      expect((err as Error).name).toBe("AbortError");
      expect(events).toEqual([]);
      expect(await read("src/App.tsx")).toBe(APP);
    });

    it("delayMs waits, and an abort during the delay ends it at once without writing (#256)", async () => {
      const slow = new FakeAgent({ delayMs: 60 });
      const t0 = Date.now();
      await run(task(), slow);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(50);

      await writeFile(join(dir, "src/App.tsx"), APP, "utf8");
      const verySlow = new FakeAgent({ delayMs: 10_000 });
      const ac = new AbortController();
      const t1 = Date.now();
      const p = verySlow.run(task(), { cwd: dir, signal: ac.signal });
      setTimeout(() => ac.abort(), 10);
      const err = await p.catch((e: Error) => e);
      expect((err as Error).name).toBe("AbortError");
      expect(Date.now() - t1).toBeLessThan(2000);
      expect(await read("src/App.tsx")).toBe(APP);
    });
  });

  describe("holdFile (INSPA_FAKE_HOLD_FILE): the test, not a clock, lets the edit go on", () => {
    const holdFile = () => join(dir, "release-the-fake-agent");
    /** Start a held run and report whether it has settled, without waiting for it. */
    function start(agent: FakeAgent, signal?: AbortSignal) {
      const events: AgentEvent[] = [];
      let settled = false;
      const done = agent.run(task(), { cwd: dir, signal, onEvent: (e) => events.push(e) }).finally(() => (settled = true));
      done.catch(() => {}); // each test awaits `done` itself
      return { done, events, settled: () => settled };
    }

    it("waits, already reporting progress, until the file is created; then edits as usual", async () => {
      const held = start(new FakeAgent({ holdFile: holdFile() }));
      await sleep(250); // five polls: still held, nothing written
      expect(held.settled()).toBe(false);
      expect(held.events.map((e) => e.message)).toEqual(["FakeAgent: editing src/App.tsx:4"]);
      expect(await read("src/App.tsx")).toBe(APP);

      await writeFile(holdFile(), "", "utf8");
      const result = await held.done;
      expect(result.changedFiles).toEqual(["src/App.tsx"]);
      expect(held.events.map((e) => e.type)).toEqual(["status", "file-changed", "status"]);
      expect(await read("src/App.tsx")).toContain('data-inspa-edit="a"');
    });

    it("does not wait when the file is already there, and holds again once it is deleted", async () => {
      const agent = new FakeAgent({ holdFile: holdFile() });
      await writeFile(holdFile(), "", "utf8");
      const t0 = Date.now();
      await run(task(), agent);
      expect(Date.now() - t0).toBeLessThan(2000);

      await rm(holdFile());
      await writeFile(join(dir, "src/App.tsx"), APP, "utf8");
      const again = start(agent);
      await sleep(150);
      expect(again.settled()).toBe(false);
      expect(await read("src/App.tsx")).toBe(APP);
      await writeFile(holdFile(), "", "utf8");
      await again.done;
      expect(await read("src/App.tsx")).toContain('data-inspa-edit="a"');
    });

    it("Stop during the hold ends it at once with an AbortError and no write, like Stop during the delay (#256)", async () => {
      const ac = new AbortController();
      const held = start(new FakeAgent({ holdFile: holdFile() }), ac.signal);
      await sleep(120);
      expect(held.settled()).toBe(false);
      const t0 = Date.now();
      ac.abort();
      const err = await held.done.catch((e: Error) => e);
      expect((err as Error).name).toBe("AbortError");
      expect(Date.now() - t0).toBeLessThan(2000);
      // Releasing after the Stop changes nothing: the run is over.
      await writeFile(holdFile(), "", "utf8");
      await sleep(120);
      expect(await read("src/App.tsx")).toBe(APP);
      expect(held.events.map((e) => e.type)).toEqual(["status"]);
    });

    it("a hold nobody releases fails the edit with a message that names the file and the env var, and writes nothing", async () => {
      const held = start(new FakeAgent({ holdFile: holdFile(), holdTimeoutMs: 150 }));
      const err = (await held.done.catch((e: Error) => e)) as Error;
      expect(err.name).toBe("Error");
      expect(err.message).toBe(
        `FakeAgent: still held after 150 ms: the hold file ${holdFile()} was never created (INSPA_FAKE_HOLD_FILE; create the file to let the edit go on)`,
      );
      expect(await read("src/App.tsx")).toBe(APP);
    });

    it("the default cap is 120 s, reported in seconds", async () => {
      expect(FAKE_HOLD_TIMEOUT_MS).toBe(120_000);
      vi.useFakeTimers();
      try {
        const held = start(new FakeAgent({ holdFile: holdFile() }));
        await vi.advanceTimersByTimeAsync(FAKE_HOLD_TIMEOUT_MS + 100);
        const err = (await held.done.catch((e: Error) => e)) as Error;
        expect(err.message).toContain("FakeAgent: still held after 120 s: the hold file");
      } finally {
        vi.useRealTimers();
      }
    });

    it("comes after delayMs when both are set", async () => {
      await writeFile(holdFile(), "", "utf8");
      const t0 = Date.now();
      await run(task(), new FakeAgent({ delayMs: 60, holdFile: holdFile() }));
      expect(Date.now() - t0).toBeGreaterThanOrEqual(50);
      expect(await read("src/App.tsx")).toContain('data-inspa-edit="a"');
    });
  });
});

describe("failFile (INSPA_FAKE_FAIL_FILE, #1509): the test decides how a run fails", () => {
  const failFile = () => join(dir, "fail-the-fake-agent");
  const failing = async (mode: string) => {
    await writeFile(failFile(), `${mode}\n`, "utf8");
    return new FakeAgent({ failFile: failFile() });
  };

  it.each([
    ["auth", /signed out of Claude Code/],
    ["not-installed", /Get Claude Code/],
    ["rate-limited", /limit/i],
    ["model-unavailable", /model/i],
  ] as const)("%s throws a classified AgentError with its fix, and writes nothing", async (mode, fix) => {
    const err = await run(task(), await failing(mode)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).kind).toBe(mode);
    expect((err as AgentError).hint).toMatch(fix);
    expect(await read("src/App.tsx")).toBe(APP);
  });

  it("timeout and crash throw an unclassified error, and write nothing", async () => {
    await expect(run(task(), await failing("timeout"))).rejects.toThrow(/timed out/);
    const crash = await run(task(), await failing("crash")).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(crash).toBeInstanceOf(Error);
    expect(crash).not.toBeInstanceOf(AgentError);
    expect(await read("src/App.tsx")).toBe(APP);
  });

  it("no-change finishes with no changed files", async () => {
    const { result } = await run(task(), await failing("no-change"));
    expect(result.changedFiles).toEqual([]);
    expect(await read("src/App.tsx")).toBe(APP);
  });

  it("edits as usual once the file is deleted or empty, so a retry can succeed", async () => {
    const agent = await failing("auth");
    await expect(run(task(), agent)).rejects.toThrow();
    await writeFile(failFile(), "", "utf8");
    expect((await run(task(), agent)).result.changedFiles).toEqual(["src/App.tsx"]);
    await writeFile(join(dir, "src/App.tsx"), APP, "utf8");
    await rm(failFile());
    expect((await run(task(), agent)).result.changedFiles).toEqual(["src/App.tsx"]);
  });

  it("fails a message with nothing picked too", async () => {
    const open = { ...task(), openRun: {} };
    await expect(run(open, await failing("crash"))).rejects.toThrow(/exited with code 1/);
    expect(await read("src/App.tsx")).toBe(APP);
  });

  it("an unknown word fails the run with a message that names the file and the known failures", async () => {
    await expect(run(task(), await failing("exploded"))).rejects.toThrow(/unknown failure "exploded".*INSPA_FAKE_FAIL_FILE.*no-change/);
  });
});

describe("FakeAgent.plan", () => {
  it("answers with fakePlanFor(n) as JSON inside a sentence, and emits one status", async () => {
    const events: AgentEvent[] = [];
    const agent = new FakeAgent();
    const out = await agent.plan({ n: 3 } as Parameters<FakeAgent["plan"]>[0], { cwd: dir, onEvent: (e) => events.push(e) });
    expect(out.startsWith("Here is the plan:\n")).toBe(true);
    expect(JSON.parse(out.slice(out.indexOf("{")))).toEqual({ directions: fakePlanFor(3) });
    expect(events).toEqual([{ type: "status", message: "FakeAgent: planning 3 directions" }]);
    expect(await agent.plan({ n: 3 } as Parameters<FakeAgent["plan"]>[0], { cwd: dir })).toBe(out);
  });

  it("rejects when already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(new FakeAgent().plan({ n: 1 } as Parameters<FakeAgent["plan"]>[0], { cwd: dir, signal: ac.signal })).rejects.toThrow(/aborted/);
  });
});
