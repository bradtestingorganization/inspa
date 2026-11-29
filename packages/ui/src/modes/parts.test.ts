import { describe, expect, it } from "vitest";
import { DEPTHS, projectDepth } from "./depth.js";
import {
  DEPTH_DEFAULT_FOR,
  SHELL_PART_BOARDS,
  SHELL_PART_GROUPS,
  SHELL_PART_IDS,
  SHELL_WORDS,
  SIZE_PRESETS,
  defaultDepth,
  shellParts,
  shellShow,
  wordsIn,
  type ShellPartId,
} from "./parts.js";
import { gitWordsIn, shellDepth } from "./shell.js";

const simple = shellParts("simple");
const pro = shellParts("pro");
const shownIn = (parts: ReturnType<typeof shellParts>, group: string) =>
  parts.filter((p) => p.group === group && p.visible && !p.id.includes(".")).map((p) => p.id);

describe("SY-3: one set of parts, two depths", () => {
  it("switching depth only flips visibility: the same parts, IDs and order, nothing converted or moved", () => {
    const strip = (parts: typeof simple) => parts.map(({ visible: _visible, ...rest }) => rest);
    expect(strip(simple)).toEqual(strip(pro));
    expect(simple.map((p) => p.id)).toEqual(SHELL_PART_IDS);
    // And back again: a round trip gives the same table.
    expect(shellParts("pro")).toEqual(pro);
    expect(shellParts("simple")).toEqual(simple);
    // Something does change, or the switch would do nothing.
    expect(simple.filter((p, i) => p.visible !== pro[i]!.visible).length).toBeGreaterThan(0);
  });

  it("has every part once, each in one of SY-3's groups, with E02 IDs", () => {
    expect(new Set(SHELL_PART_IDS).size).toBe(SHELL_PART_IDS.length);
    for (const p of pro) {
      expect(SHELL_PART_GROUPS).toContain(p.group);
      expect(p.id).toMatch(/^(SH|FR|OV|PN|IN|CM|RN)-\d+(\.[a-z-]+)?$/);
    }
    expect(Object.keys(SHELL_PART_BOARDS)).toEqual([...SHELL_PART_GROUPS]);
    // Groups appear in SY-3's order.
    const firstOf = SHELL_PART_GROUPS.map((g) => pro.findIndex((p) => p.group === g));
    expect([...firstOf].sort((a, b) => a - b)).toEqual(firstOf);
  });

  it("a piece of a part only shows where its part shows", () => {
    for (const parts of [simple, pro]) {
      const byId = new Map(parts.map((p) => [p.id, p]));
      for (const p of parts.filter((x) => x.id.includes("."))) {
        const parent = byId.get(p.id.split(".")[0] as ShellPartId);
        expect(parent, p.id).toBeDefined();
        if (p.visible) expect(parent!.visible, p.id).toBe(true);
      }
    }
  });

  it("Pro shows everything", () => {
    expect(pro.every((p) => p.visible)).toBe(true);
  });

  it("Islands: mark, project, status, History, Share and Make it real; no session chip, no step count", () => {
    expect(shownIn(simple, "islands")).toEqual(["SH-7", "SH-8", "SH-9", "SH-10", "SH-12", "SH-13", "SH-14", "SH-15", "SH-16", "SH-17"]);
    const show = shellShow("simple");
    expect([show["SH-11"], show["SH-12.count"], show["SH-9.facts"]]).toEqual([false, false, false]);
  });

  it("Rail: Simple has Pages, Library, Comments; Pro has Screens, Layers, Library, Checks, Comments", () => {
    const rail = (depth: "simple" | "pro") => {
      const show = shellShow(depth);
      const words = SHELL_WORDS[depth].rail;
      return (["PN-3", "PN-4", "PN-5", "PN-8", "PN-9"] as const).filter((id) => show[id]).map((id) => words[id]);
    };
    expect(rail("simple")).toEqual(["Pages", "Library", "Comments"]);
    expect(rail("pro")).toEqual(["Screens", "Layers", "Library", "Checks", "Comments"]);
  });

  it("Frames: page names only, Phone, Tablet and Desktop only", () => {
    const show = shellShow("simple");
    expect([show["FR-2"], show["FR-2.route"], show["FR-5"], show["FR-5.breakpoints"], show["FR-5.custom"]]).toEqual([true, false, true, false, false]);
    expect(SHELL_WORDS.simple.sizes.map((s) => s.label)).toEqual(["Phone", "Tablet", "Desktop"]);
    expect(SIZE_PRESETS.map((s) => s.width)).toEqual([390, 834, 1440]);
    expect(show["FR-9"]).toBe(true);
  });

  it("Overlay: outline and a plain name; no file and line, measure or spacing handles", () => {
    const show = shellShow("simple");
    expect([show["OV-1"], show["OV-3"], show["OV-3.source"], show["OV-5"], show["OV-6"]]).toEqual([true, true, false, false, false]);
  });

  it("Inspector: no scope chip, props, Code tab or source path; Just this or Everywhere", () => {
    const show = shellShow("simple");
    expect([show["IN-3"], show["IN-5"], show["IN-12"], show["IN-2.source"], show["IN-4.like-this"]]).toEqual([false, false, false, false, false]);
    expect([show["IN-7"], show["IN-8"], show["IN-9"]]).toEqual([true, true, true]);
    // E09: Layout is "Size only"; Border, radius, effects is "Radius and shadow only".
    expect([show["IN-6"], show["IN-6.flow"]]).toEqual([true, false]);
    expect([show["IN-10"], show["IN-10.border"], show["IN-10.effects"]]).toEqual([true, false, false]);
    expect(SHELL_WORDS.simple.usedOn).toBe("Changes {n} pages");
    expect(SHELL_WORDS.simple.shareFirst).toBe("Share a link");
    expect(SHELL_WORDS.simple.appliesTo).toEqual(["Just this", "Everywhere"]);
    expect(SHELL_WORDS.pro.appliesTo).toEqual(["This one", "Like this", "Component"]);
  });

  it("Composer: three tools, ×3 on, Go; no mentions, rule chip or agent picker", () => {
    const show = shellShow("simple");
    expect([show["CM-2.interact"], show["CM-2.draft"], show["CM-5"], show["CM-8"], show["CM-9"]]).toEqual([false, false, false, false, false]);
    expect(show["CM-7"]).toBe(true);
    expect(shellDepth("simple").defaultOptions).toBe(3);
    expect(SHELL_WORDS.simple.send).toBe("Go");
  });

  it("Runs: Working… and Needs you, no file, step, cost or terminal; one fix tried first", () => {
    const show = shellShow("simple");
    expect([show["RN-3.file"], show["RN-3.step"], show["RN-3.cost"], show["RN-3.terminal"], show["RN-2.queue"]]).toEqual([false, false, false, false, false]);
    expect(SHELL_WORDS.simple.runs).toEqual({ working: "Working…", needsYou: "Needs you" });
    expect(shellDepth("simple").autoFix).toBe(true);
  });

  it("agrees with the flags the shell already reads, so nothing hides twice or not at all", () => {
    for (const d of DEPTHS) {
      const s = shellDepth(d);
      expect(s.show["PN-4"]).toBe(s.layers);
      expect(s.show["RN-3.terminal"]).toBe(s.terminal);
      expect(s.show["RN-3.file"]).toBe(s.filePaths);
      expect(s.show["OV-3.source"]).toBe(s.filePaths);
      expect(s.show["IN-2.source"]).toBe(s.filePaths);
      expect(s.show["IN-14.names"]).toBe(s.tokenNames);
      expect(s.show["IN-12"]).toBe(s.diff);
      expect(s.show["SH-11"]).toBe(s.gitWords);
      expect(s.words.handOff).toBe(s.leaving.label);
    }
  });
});

describe("Simple's words", () => {
  it("come from each board's Simple column", () => {
    const w = SHELL_WORDS.simple;
    expect(w.states).toBe("Looks like");
    expect(w.stateNames).toEqual({ data: "Normal", empty: "Empty", loading: "Loading", error: "Problem" });
    expect(w.handOff).toBe("Make it real");
    expect(w.noScreens).toBe("No pages found yet");
    expect(w.spread).toBe("Show all looks");
    expect(w.pin).toBe("Save this view");
    expect(new Set(Object.values(w.appStatus))).toEqual(new Set(["Ready", "Starting", "Something broke", "Paused"]));
    expect(w.appStatus.running).toBe("Ready");
    expect(w.appStatus.broken).toBe("Something broke");
    expect(w.appStatus.stopped).toBe("Paused");
  });

  it("have no git words", () => {
    for (const word of wordsIn(SHELL_WORDS.simple)) expect(gitWordsIn(word), word).toEqual([]);
  });

  it("cover the same things at both depths", () => {
    const shape = (v: unknown): unknown =>
      Array.isArray(v) ? "list" : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v;
    expect(shape(SHELL_WORDS.simple)).toEqual(shape(SHELL_WORDS.pro));
  });

  it("are plain data the host can pass to @inspa/editor", () => {
    const s = shellDepth("simple");
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});

describe("defaultDepth (SY-3, Default for)", () => {
  it("Simple for HTML/CSS projects, new projects and Cloud editors joining from the browser", () => {
    expect(defaultDepth({ componentLibrary: false, htmlCss: true })).toBe("simple");
    expect(defaultDepth({ componentLibrary: true, isNew: true })).toBe("simple");
    expect(defaultDepth({ componentLibrary: true, fromBrowser: true })).toBe("simple");
  });

  it("Pro for repos with a component library", () => {
    expect(defaultDepth({ componentLibrary: true })).toBe("pro");
  });

  it("agrees with the classic editor's projectDepth where that one knows enough", () => {
    for (const componentLibrary of [true, false]) expect(defaultDepth({ componentLibrary })).toBe(projectDepth({ componentLibrary }));
  });

  it("words the rule as the board does", () => {
    expect(DEPTH_DEFAULT_FOR.simple).toEqual(["HTML/CSS projects", "new projects", "Cloud editors joining from the browser"]);
    for (const word of DEPTH_DEFAULT_FOR.simple) expect(gitWordsIn(word)).toEqual([]);
  });
});
