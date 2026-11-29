import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultWorkspace, draftPrompt, loadWorkspace, parseWorkspace, saveWorkspace, workspacePath } from "./workspace.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-ws-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("workspace store", () => {
  it("defaults to one desktop screen of / when there is no file", async () => {
    const { workspace, warning } = await loadWorkspace(root);
    expect(warning).toBeUndefined();
    expect(workspace).toEqual(defaultWorkspace());
    expect(workspace.screens).toEqual([expect.objectContaining({ route: "/", viewport: "desktop" })]);
  });

  it("says a project is fresh (#1374) only until a layout is saved or a corrupt one is moved aside", async () => {
    expect((await loadWorkspace(root)).fresh).toBe(true);
    await saveWorkspace(root, defaultWorkspace());
    expect((await loadWorkspace(root)).fresh).toBeUndefined();
    writeFileSync(workspacePath(root), "{not json");
    const corrupt = await loadWorkspace(root);
    expect(corrupt.warning).toMatch(/could not be read/);
    expect(corrupt.fresh).toBeUndefined();
  });

  it("saves and loads a layout, in .inspa/ with its self-ignoring .gitignore", async () => {
    const ws = {
      schemaVersion: 2,
      screens: [
        { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
        { id: "b", route: "/settings", viewport: "phone", x: 1400, y: 40, w: 390, h: 844, label: "Settings" },
      ],
    };
    await saveWorkspace(root, ws);
    expect(readFileSync(path.join(root, ".inspa", ".gitignore"), "utf8")).toContain("*");
    expect(JSON.parse(readFileSync(workspacePath(root), "utf8"))).toEqual(ws);
    expect((await loadWorkspace(root)).workspace).toEqual(ws);
  });

  it("rejects a save that isn't a workspace", async () => {
    await expect(saveWorkspace(root, { screens: "nope" })).rejects.toThrow(/screens/);
    // A version this build doesn't know is refused, never guessed at.
    await expect(saveWorkspace(root, { schemaVersion: 3, screens: [] })).rejects.toThrow(/schemaVersion/);
    expect(existsSync(workspacePath(root))).toBe(false);
  });

  it("keeps the Design system page (design-system canvas); screens, absent or anything else is the default", async () => {
    const screens = defaultWorkspace().screens;
    expect(parseWorkspace({ schemaVersion: 2, screens, page: "system" }).page).toBe("system");
    for (const page of [undefined, "screens", "tokens", 3]) expect(parseWorkspace({ schemaVersion: 2, screens, page })).not.toHaveProperty("page");
    await saveWorkspace(root, { schemaVersion: 2, screens, page: "system" });
    expect((await loadWorkspace(root)).workspace.page).toBe("system");
  });

  it("migrates a draft without schemaVersion or sizes, and drops bad or duplicate screens", () => {
    const ws = parseWorkspace({
      screens: [
        { id: "a", route: "/", viewport: "tablet", x: 5, y: 6 },
        { id: "a", route: "/dup", viewport: "phone", x: 0, y: 0, w: 1, h: 1 },
        { id: "c", route: "no-slash", viewport: "phone", x: 0, y: 0, w: 1, h: 1 },
        { id: "d", route: "/x", viewport: "watch", x: 0, y: 0, w: 1, h: 1 },
        null,
      ],
    });
    expect(ws).toEqual({ schemaVersion: 2, screens: [{ id: "a", route: "/", viewport: "tablet", x: 5, y: 6, w: 768, h: 1024 }] });
  });

  it("migrates a version 1 file to version 2 unchanged (#1375, #1377)", async () => {
    const v1 = {
      schemaVersion: 1,
      screens: [
        { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, dataState: "empty" },
        { id: "b", route: "/settings", viewport: "phone", x: 1400, y: 0, w: 390, h: 844 },
      ],
      sections: [{ id: "sec1", name: "Billing", x: -80, y: -120, w: 2000, h: 1100, screens: ["a", "b"] }],
      flows: [{ id: "f1", name: "Pay", screens: ["a", "b"] }],
    };
    mkdirSync(path.join(root, ".inspa"), { recursive: true });
    writeFileSync(workspacePath(root), JSON.stringify(v1));
    const loaded = await loadWorkspace(root);
    expect(loaded.warning).toBeUndefined();
    expect(loaded.workspace).toEqual({ ...v1, schemaVersion: 2 });
    // Saved back as version 2; the file on disk says so.
    await saveWorkspace(root, loaded.workspace);
    expect(JSON.parse(readFileSync(workspacePath(root), "utf8")).schemaVersion).toBe(2);
  });

  it("keeps a screen's states and component nodes (version 2), and drops malformed ones", async () => {
    const ws = {
      schemaVersion: 2 as const,
      screens: [{ id: "a", route: "/invoices", viewport: "desktop" as const, x: 0, y: 0, w: 1280, h: 800, states: ["empty", "error", "loading", "request-error"] }],
      sections: [{ id: "sec1", name: "System", x: 3000, y: -200, w: 1200, h: 900, screens: [], components: ["c1"] }],
      components: [
        { id: "c1", name: "Button", file: "src/components/Button.tsx", x: 3100, y: 0, w: 748, h: 412, rows: [{ prop: "variant", values: ["primary", "secondary"] }] },
        { id: "c2", name: "Card", file: "src/components/Card.tsx", x: 4400, y: 0, w: 488, h: 292 },
      ],
    };
    await saveWorkspace(root, ws);
    expect((await loadWorkspace(root)).workspace).toEqual(ws);
    const parsed = parseWorkspace({
      schemaVersion: 2,
      screens: [{ id: "a", route: "/", viewport: "desktop", x: 0, y: 0, states: ["empty", "empty", "<b>", 3] }],
      sections: [
        { id: "s1", name: "One", x: 0, y: 0, w: 10, h: 10, screens: [], components: ["c1", "ghost", "c1"] },
        { id: "s2", name: "Two", x: 0, y: 0, w: 10, h: 10, screens: [], components: ["c1"] },
      ],
      components: [
        { id: "c1", name: "Button", file: "src/Button.tsx", x: 0, y: 0, w: 100, h: 100, rows: [{ prop: "variant", values: ["a", "a", 3] }, { prop: "variant", values: ["b"] }, { prop: "", values: ["x"] }, { prop: "size", values: [] }] },
        { id: "c1", name: "Dup", file: "src/Dup.tsx", x: 0, y: 0, w: 100, h: 100 },
        { id: "c3", name: "", file: "src/NoName.tsx", x: 0, y: 0, w: 100, h: 100 },
        { id: "c4", name: "NoSize", file: "src/NoSize.tsx", x: 0, y: 0, w: 0, h: 100 },
      ],
    });
    expect(parsed.screens[0]!.states).toEqual(["empty"]);
    expect(parsed.components).toEqual([{ id: "c1", name: "Button", file: "src/Button.tsx", x: 0, y: 0, w: 100, h: 100, rows: [{ prop: "variant", values: ["a"] }] }]);
    expect(parsed.sections!.map((x) => x.components)).toEqual([["c1"], undefined]);
    expect(() => parseWorkspace({ screens: [], components: {} })).toThrow(/components/);
  });

  it("moves a corrupt file aside with a warning instead of crashing", async () => {
    mkdirSync(path.join(root, ".inspa"), { recursive: true });
    writeFileSync(workspacePath(root), "{not json");
    const { workspace, warning } = await loadWorkspace(root);
    expect(workspace).toEqual(defaultWorkspace());
    expect(warning).toMatch(/could not be read/);
    expect(existsSync(workspacePath(root))).toBe(false);
    expect(readdirSync(path.join(root, ".inspa")).some((f) => f.startsWith("workspace.json.corrupt-"))).toBe(true);
  });

  it("keeps per-screen settings (#328): custom size, theme and data state; drops bad ones", async () => {
    const ws = {
      schemaVersion: 2 as const,
      screens: [
        { id: "a", route: "/", viewport: "custom" as const, x: 0, y: 0, w: 1000, h: 600, theme: "dark", dataState: "empty" },
        { id: "b", route: "/", viewport: "phone" as const, x: 1200, y: 0, w: 390, h: 844, dataState: "loading", branch: "main" as const },
      ],
    };
    await saveWorkspace(root, ws);
    expect((await loadWorkspace(root)).workspace).toEqual(ws);
    const bad = parseWorkspace({
      screens: [
        { id: "c", route: "/", viewport: "custom", x: 0, y: 0 },
        { id: "d", route: "/", viewport: "desktop", x: 0, y: 0, theme: "<script>", dataState: 3, branch: "feature" },
      ],
    });
    expect(bad.screens).toEqual([{ id: "d", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }]);
  });

  it("keeps sections (#330) and drops unknown or duplicate members", async () => {
    const ws = {
      schemaVersion: 2 as const,
      screens: [
        { id: "a", route: "/", viewport: "desktop" as const, x: 0, y: 0, w: 1280, h: 800 },
        { id: "b", route: "/settings", viewport: "desktop" as const, x: 1400, y: 0, w: 1280, h: 800 },
      ],
      sections: [{ id: "sec1", name: "Onboarding", x: -80, y: -184, w: 2840, h: 1064, screens: ["a", "b"] }],
    };
    await saveWorkspace(root, ws);
    expect((await loadWorkspace(root)).workspace).toEqual(ws);
    const parsed = parseWorkspace({
      ...ws,
      sections: [
        { id: "s1", name: "  ", x: 0, y: 0, w: 10, h: 10, screens: ["a", "ghost", "a"] },
        { id: "s2", name: "Two", x: 0, y: 0, w: 10, h: 10, screens: ["a", "b"] },
        { id: "s3", name: "Bad", x: 0, y: 0, w: 0, h: 10, screens: [] },
      ],
    });
    expect(parsed.sections).toEqual([
      { id: "s1", name: "Section", x: 0, y: 0, w: 10, h: 10, screens: ["a"] },
      { id: "s2", name: "Two", x: 0, y: 0, w: 10, h: 10, screens: ["b"] },
    ]);
    expect(() => parseWorkspace({ screens: [], sections: {} })).toThrow(/sections/);
  });
  it("keeps flows (#331) in order, drops unknown screens and repeats, keeps empty flows", async () => {
    const ws = {
      schemaVersion: 2 as const,
      screens: [
        { id: "a", route: "/", viewport: "desktop" as const, x: 0, y: 0, w: 1280, h: 800 },
        { id: "b", route: "/settings", viewport: "desktop" as const, x: 1400, y: 0, w: 1280, h: 800 },
      ],
      flows: [{ id: "f1", name: "Checkout", screens: ["b", "a"] }],
    };
    await saveWorkspace(root, ws);
    expect((await loadWorkspace(root)).workspace).toEqual(ws);
    const parsed = parseWorkspace({
      ...ws,
      flows: [
        { id: "f1", name: " ", screens: ["a", "ghost", "a", "b"] },
        { id: "f1", name: "Dup", screens: [] },
        { id: "f2", name: "Empty", screens: [] },
        { name: "no id", screens: ["a"] },
      ],
    });
    expect(parsed.flows).toEqual([
      { id: "f1", name: "Flow", screens: ["a", "b"] },
      { id: "f2", name: "Empty", screens: [] },
    ]);
    expect(() => parseWorkspace({ screens: [], flows: {} })).toThrow(/flows/);
  });
});

describe("Scratch on the canvas (Ink v8)", () => {
  it("keeps well-formed notes and drafts, drops broken ones, and builds a draft's prompt top to bottom", () => {
    const ws = parseWorkspace({
      schemaVersion: 2,
      screens: [],
      scratch: [
        { id: "n1", kind: "note", x: 0, y: 0, w: 300, h: 200, text: "Finance wants the total first" },
        { id: "d1", kind: "draft", x: 400, y: 0, w: 1280, h: 800, name: "Settings", blocks: [
          { id: "b2", label: "Save button", x: 40, y: 600, w: 200, h: 48 },
          { id: "b1", label: "Profile form", x: 40, y: 120, w: 600, h: 300 },
          { id: "b1", label: "dup", x: 0, y: 0, w: 1, h: 1 },
        ] },
        { id: "n1", kind: "note", x: 0, y: 0, w: 1, h: 1 },
        { id: "x", kind: "doodle", x: 0, y: 0, w: 1, h: 1 },
        { id: "y", kind: "note", x: 0, y: 0, w: 0, h: 1 },
      ],
    });
    expect(ws.scratch?.map((s) => s.id)).toEqual(["n1", "d1"]);
    expect(ws.scratch?.[1]?.blocks).toHaveLength(2);
    expect(draftPrompt(ws.scratch![1]!)).toBe("Settings: a new screen with, from top to bottom: Profile form; Save button. Use the app's existing components and tokens.");
    expect(() => parseWorkspace({ screens: [], scratch: {} })).toThrow(/scratch/);
  });

  it("keeps a component proposal's sheet by its PascalCase name", () => {
    const ws = parseWorkspace({
      screens: [],
      scratch: [
        { id: "p1", kind: "proposal", x: 0, y: 0, w: 480, h: 320, name: "StatusCell" },
        { id: "p2", kind: "proposal", x: 0, y: 0, w: 480, h: 320, name: "../x" },
        { id: "p3", kind: "proposal", x: 0, y: 0, w: 480, h: 320 },
      ],
    });
    expect(ws.scratch).toEqual([{ id: "p1", kind: "proposal", x: 0, y: 0, w: 480, h: 320, name: "StatusCell" }]);
  });

  it("keeps a sketch (H3) with its well-formed marks, and a section's kind (B2)", () => {
    const ws = parseWorkspace({
      schemaVersion: 2,
      screens: [],
      sections: [
        { id: "s1", name: "Scratch", kind: "scratch", x: 0, y: 0, w: 100, h: 100, screens: [] },
        { id: "s2", name: "Billing", kind: "nonsense", x: 0, y: 0, w: 100, h: 100, screens: [] },
      ],
      scratch: [
        {
          id: "k1",
          kind: "sketch",
          x: 0,
          y: 0,
          w: 1200,
          h: 760,
          name: " Settings ",
          marks: [
            { kind: "box", x: 40, y: 40, w: 300, h: 100 },
            { kind: "pen", points: [{ x: 1, y: 1 }, { x: 9, y: 9 }, { x: "a", y: 3 }] },
            { kind: "pen", points: [{ x: 1, y: 1 }] },
            { kind: "arrow", from: { x: 0, y: 0 }, to: { x: 5, y: 5 } },
            { kind: "note", at: { x: 50, y: 50 }, text: " table " },
            { kind: "note", at: { x: 50, y: 50 }, text: "" },
            { kind: "laser" },
          ],
        },
      ],
    });
    expect(ws.sections?.map((s) => s.kind)).toEqual(["scratch", undefined]);
    expect(ws.scratch?.[0]).toEqual({
      id: "k1",
      kind: "sketch",
      x: 0,
      y: 0,
      w: 1200,
      h: 760,
      name: "Settings",
      marks: [
        { kind: "box", x: 40, y: 40, w: 300, h: 100 },
        { kind: "pen", points: [{ x: 1, y: 1 }, { x: 9, y: 9 }] },
        { kind: "arrow", from: { x: 0, y: 0 }, to: { x: 5, y: 5 } },
        { kind: "note", at: { x: 50, y: 50 }, text: "table" },
      ],
    });
  });
});

describe("blank-canvas drafts (#236, #281)", () => {
  const item = (n: number) => ({ id: `i${n}`, component: "Button", import: "src/components/Button.tsx", props: { label: `Go ${n}`, size: 2, primary: n % 2 === 0 }, x: n * 10, y: 0, w: 320, h: 160 });
  const draft = { id: "bd1", draft: "welcome-screen", x: 1500, y: -200, w: 1280, h: 800, items: [1, 2, 3, 4, 5, 6].map(item) };

  it("saves and loads a blank draft and its six items unchanged", async () => {
    const ws = { ...defaultWorkspace(), blankDrafts: [draft] };
    expect(await saveWorkspace(root, ws)).toEqual(ws);
    const { workspace } = await loadWorkspace(root);
    expect(workspace.blankDrafts).toEqual([draft]);
    expect(workspace.blankDrafts?.[0]?.items).toHaveLength(6);
  });

  it("stays absent when there are none, or none are well formed", () => {
    expect(parseWorkspace(defaultWorkspace())).not.toHaveProperty("blankDrafts");
    expect(parseWorkspace({ ...defaultWorkspace(), blankDrafts: [] })).not.toHaveProperty("blankDrafts");
    expect(parseWorkspace({ ...defaultWorkspace(), blankDrafts: "nope" })).not.toHaveProperty("blankDrafts");
    expect(parseWorkspace({ ...defaultWorkspace(), blankDrafts: [{ ...draft, draft: "Not A Folder" }] })).not.toHaveProperty("blankDrafts");
  });

  it("drops malformed drafts and items, repeated ids and bad props, and keeps an empty draft", () => {
    const ws = parseWorkspace({
      ...defaultWorkspace(),
      blankDrafts: [
        {
          ...draft,
          items: [
            item(1),
            item(1), // repeated id
            { ...item(2), w: 0 },
            { ...item(3), component: "" },
            { ...item(4), import: 7 },
            { ...item(5), x: Number.NaN },
            null,
            { ...item(6), props: { "ok-key": "x".repeat(600), "bad key": 1, n: Number.POSITIVE_INFINITY, obj: { a: 1 }, flag: false } },
          ],
        },
        { ...draft, draft: "other" }, // repeated id
        { ...draft, id: "", draft: "other" },
        { ...draft, id: "bd2", draft: "-bad-" },
        { ...draft, id: "bd3", h: -1 },
        { id: "bd4", draft: "empty", x: 0, y: 0, w: 400, h: 300 },
        "junk",
      ],
    });
    expect(ws.blankDrafts?.map((d) => d.id)).toEqual(["bd1", "bd4"]);
    const [kept, empty] = ws.blankDrafts!;
    expect(kept!.items.map((i) => i.id)).toEqual(["i1", "i6"]);
    expect(kept!.items[1]!.props).toEqual({ "ok-key": "x".repeat(500), flag: false });
    expect(empty!.items).toEqual([]);
  });

  it("keeps at most 40 drafts and 60 items a draft", () => {
    const many = Array.from({ length: 45 }, (_, n) => ({ ...draft, id: `d${n}`, items: Array.from({ length: 70 }, (_, k) => item(k)) }));
    const ws = parseWorkspace({ ...defaultWorkspace(), blankDrafts: many });
    expect(ws.blankDrafts).toHaveLength(40);
    expect(ws.blankDrafts![0]!.items).toHaveLength(60);
  });
});
