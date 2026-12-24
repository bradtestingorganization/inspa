/** Designer controls (Ink v8): scope, locks and ask-first in `.inspa/controls.json`, and the House rules writer. */
import { execFileSync } from "node:child_process";
import { cpSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyLeash,
  CONTROLS_FILE,
  DEFAULT_ASK_FIRST,
  DEFAULT_CONTROLS,
  DEFAULT_GUEST_SETTINGS,
  describeControls,
  HOUSE_RULES_FILE,
  leashFor,
  lockedAmong,
  lockKey,
  parseRunLeash,
  readAgentControls,
  readHouseRules,
  runEdit,
  writeAgentControls,
  writeHouseRules,
  type AgentAdapter,
  type EditTask,
} from "./index.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));
let dir = "";
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-controls-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("lockKey", () => {
  it("keeps file and line, drops the column, refuses paths outside the project", () => {
    expect(lockKey("src/App.tsx:7:7")).toBe("src/App.tsx:7");
    expect(lockKey("src\\App.tsx:12")).toBe("src/App.tsx:12");
    expect(lockKey("src/App.tsx")).toBeNull();
    expect(lockKey("/etc/passwd:1")).toBeNull();
    expect(lockKey("../x.tsx:1")).toBeNull();
  });
});

describe("readAgentControls / writeAgentControls", () => {
  it("reads the defaults when there is no file or it is broken", () => {
    expect(readAgentControls(dir)).toEqual(DEFAULT_CONTROLS);
    mkdirSync(path.join(dir, ".inspa"));
    writeFileSync(path.join(dir, CONTROLS_FILE), "{ not json");
    expect(readAgentControls(dir)).toEqual(DEFAULT_CONTROLS);
  });

  it("merges a patch, locks and unlocks one location, and keeps the file", () => {
    expect(writeAgentControls(dir, { scope: "element", askFirst: true })).toEqual({
      scope: "element",
      locks: [],
      askFirst: true,
      visualOnly: false,
      approval: DEFAULT_ASK_FIRST,
      guests: DEFAULT_GUEST_SETTINGS,
    });
    expect(writeAgentControls(dir, { visualOnly: false }).visualOnly).toBe(false);
    expect(readAgentControls(dir).visualOnly).toBe(false);
    expect(writeAgentControls(dir, { visualOnly: true }).visualOnly).toBe(true);
    writeAgentControls(dir, { lock: "src/App.tsx:7:7" });
    writeAgentControls(dir, { lock: "src/App.tsx:7:9" });
    expect(readAgentControls(dir).locks).toEqual(["src/App.tsx:7"]);
    expect(writeAgentControls(dir, { unlock: "src/App.tsx:7" }).locks).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(dir, CONTROLS_FILE), "utf8"))).toMatchObject({ scope: "element", askFirst: true });
  });

  it("refuses a bad field and changes nothing", () => {
    expect(() => writeAgentControls(dir, { scope: "everything" })).toThrow(/scope must be one of/);
    expect(() => writeAgentControls(dir, { askFirst: "yes" })).toThrow(/askFirst/);
    expect(() => writeAgentControls(dir, { visualOnly: 0 })).toThrow(/visualOnly/);
    expect(() => writeAgentControls(dir, { lock: "nowhere" })).toThrow(/source location/);
    expect(() => writeAgentControls(dir, [])).toThrow(/JSON object/);
    expect(() => writeAgentControls(dir, { approval: { maxFiles: -1 } })).toThrow(/maxFiles/);
    expect(() => writeAgentControls(dir, { approval: { maxFiles: 2.5 } })).toThrow(/maxFiles/);
    expect(() => writeAgentControls(dir, { approval: { newDependencies: "yes" } })).toThrow(/newDependencies/);
    expect(() => writeAgentControls(dir, { approval: true })).toThrow(/approval must be an object/);
    expect(readAgentControls(dir)).toEqual(DEFAULT_CONTROLS);
  });

  it("replaces the file in one step, so a reader never sees it half-written (#239)", () => {
    writeAgentControls(dir, { visualOnly: false });
    // A hard link still names the old file after a rename over it; an in-place write would change both.
    const old = path.join(dir, "old-controls.json");
    linkSync(path.join(dir, CONTROLS_FILE), old);
    writeAgentControls(dir, { scope: "screen" });
    expect(JSON.parse(readFileSync(old, "utf8"))).toMatchObject({ visualOnly: false, scope: "component" });
    expect(readAgentControls(dir)).toMatchObject({ visualOnly: false, scope: "screen" });
    expect(readdirSync(path.join(dir, ".inspa"))).toEqual(["controls.json"]);
  });
});

describe("ask first rules (#142)", () => {
  it("default to 20 files, new dependencies and locked elements", () => {
    expect(DEFAULT_ASK_FIRST).toEqual({ maxFiles: 20, newDependencies: false, lockedElements: true });
    expect(readAgentControls(dir).approval).toEqual(DEFAULT_ASK_FIRST);
  });

  it("still loads an old controls.json with the boolean askFirst: true holds everything, as before", () => {
    mkdirSync(path.join(dir, ".inspa"));
    writeFileSync(path.join(dir, CONTROLS_FILE), JSON.stringify({ scope: "screen", locks: ["src/A.tsx:3"], askFirst: true }));
    expect(readAgentControls(dir)).toEqual({
      scope: "screen",
      locks: ["src/A.tsx:3"],
      askFirst: true,
      visualOnly: false,
      approval: DEFAULT_ASK_FIRST,
      guests: DEFAULT_GUEST_SETTINGS,
    });
    writeFileSync(path.join(dir, CONTROLS_FILE), JSON.stringify({ scope: "component", locks: [], askFirst: false }));
    expect(readAgentControls(dir)).toMatchObject({ askFirst: false, approval: DEFAULT_ASK_FIRST });
  });

  it("merges one rule at a time and keeps the others; a broken saved rule reads as its default", () => {
    expect(writeAgentControls(dir, { approval: { maxFiles: 2 } }).approval).toEqual({ maxFiles: 2, newDependencies: false, lockedElements: true });
    expect(writeAgentControls(dir, { approval: { lockedElements: false } }).approval).toEqual({ maxFiles: 2, newDependencies: false, lockedElements: false });
    expect(JSON.parse(readFileSync(path.join(dir, CONTROLS_FILE), "utf8")).approval).toEqual({ maxFiles: 2, newDependencies: false, lockedElements: false });
    writeFileSync(path.join(dir, CONTROLS_FILE), JSON.stringify({ approval: { maxFiles: "many", newDependencies: true } }));
    expect(readAgentControls(dir).approval).toEqual({ maxFiles: 20, newDependencies: true, lockedElements: true });
  });
});

describe("describeControls and lockedAmong", () => {
  it("says nothing for the defaults; names the scope and every lock otherwise", () => {
    expect(describeControls(DEFAULT_CONTROLS)).toEqual([]);
    const text = describeControls({ ...DEFAULT_CONTROLS, scope: "element", locks: ["src/A.tsx:3"] }).join("\n");
    expect(text).toContain("Change only the selected element");
    expect(text).toContain("src/A.tsx:3");
    expect(lockedAmong({ locks: ["src/A.tsx:3"] }, ["src/B.tsx:1:1", "src/A.tsx:3:9"])).toBe("src/A.tsx:3");
    expect(lockedAmong({ locks: [] }, ["src/A.tsx:3:9"])).toBeNull();
  });
});

describe("controls in an edit (runEdit)", () => {
  beforeEach(() => {
    cpSync(FIXTURE, dir, { recursive: true });
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  });
  const selection = { src: "src/App.tsx:7:7", component: "App" };
  const spy = (seen: EditTask[]): AgentAdapter => ({ name: "spy", run: async (task) => (seen.push(task), { changedFiles: [], summary: "nothing" }) });

  it("refuses an edit on a locked element before the agent starts", async () => {
    writeAgentControls(dir, { lock: selection.src });
    const seen: EditTask[] = [];
    const res = await runEdit({ root: dir, selection, prompt: "make it pop", agent: spy(seen) }).result;
    expect(res).toMatchObject({ type: "error" });
    expect(JSON.stringify(res)).toContain("locked from the agent");
    expect(seen).toHaveLength(0);
  });

  it("refuses a selection that names the locked element another way (#198: as guest admission resolves it)", async () => {
    writeAgentControls(dir, { lock: selection.src });
    for (const src of ["./src/App.tsx:7:7", "src/x/../App.tsx:7", path.join(dir, "src/App.tsx:7:3")]) {
      const seen: EditTask[] = [];
      const res = await runEdit({ root: dir, selection: { ...selection, src }, prompt: "make it pop", agent: spy(seen) }).result;
      expect(JSON.stringify(res), src).toContain("src/App.tsx:7 is locked from the agent");
      expect(seen, src).toHaveLength(0);
    }
    expect(lockedAmong({ locks: ["src/App.tsx:7"] }, ["./src/App.tsx:7:1"], dir)).toBe("src/App.tsx:7");
    expect(lockedAmong({ locks: ["src/App.tsx:7"] }, ["SRC/App.tsx:7"], dir)).toBe("src/App.tsx:7");
    // What is inside it is locked with it (#946); the heading beside it is not.
    expect(lockedAmong({ locks: ["src/App.tsx:7"] }, ["./src/App.tsx:12:9"], dir)).toBe("src/App.tsx:7");
    expect(lockedAmong({ locks: ["src/App.tsx:7"] }, ["./src/App.tsx:6:7"], dir)).toBeNull();
    // Without a root, only the same text meets a lock (as before).
    expect(lockedAmong({ locks: ["src/App.tsx:7"] }, ["./src/App.tsx:7:1"])).toBeNull();
  });

  it("tells the agent the scope and the other locks, with the house rules", async () => {
    writeHouseRules(dir, "- Cards never get a shadow.");
    writeAgentControls(dir, { scope: "element", lock: "src/Other.tsx:4" });
    const seen: EditTask[] = [];
    await runEdit({ root: dir, selection, prompt: "make it pop", agent: spy(seen) }).result;
    expect(seen[0]!.rules).toContain("- Cards never get a shadow.");
    expect(seen[0]!.rules).toContain("Change only the selected element");
    expect(seen[0]!.rules).toContain("src/Other.tsx:4");
    expect(seen[0]!.visualOnly).toBe(false);
  });

  it("passes Visual only on to the agent when the project turned it on (#239)", async () => {
    writeAgentControls(dir, { visualOnly: true });
    const seen: EditTask[] = [];
    await runEdit({ root: dir, selection, prompt: "make it pop", agent: spy(seen) }).result;
    expect(seen[0]!.visualOnly).toBe(true);
  });
  it("a run's leash (#1009, CM-3e) is over the project's Visual only for that run, and nothing is written", async () => {
    writeAgentControls(dir, { visualOnly: true });
    const saved = readFileSync(path.join(dir, CONTROLS_FILE), "utf8");
    const seen: EditTask[] = [];
    await runEdit({ root: dir, selection, prompt: "make it pop", agent: spy(seen), leash: leashFor("auto") }).result;
    await runEdit({ root: dir, selection, prompt: "make it pop", agent: spy(seen) }).result;
    writeAgentControls(dir, { visualOnly: false });
    await runEdit({ root: dir, selection, prompt: "make it pop", agent: spy(seen), leash: leashFor("visual") }).result;
    expect(seen.map((t) => t.visualOnly)).toEqual([false, true, true]);
    writeAgentControls(dir, { visualOnly: true });
    expect(readFileSync(path.join(dir, CONTROLS_FILE), "utf8")).toBe(saved);
  });
});

describe("a run's leash (#1009, E10 › CM-3e)", () => {
  it("leashFor: Ask holds every file, Visual only is the house rules at 20 files, Auto drops the behaviour hold", () => {
    expect(leashFor("ask")).toEqual({ visualOnly: true, approval: { maxFiles: 0 } });
    expect(leashFor("visual")).toEqual({ visualOnly: true, approval: { maxFiles: 20 } });
    expect(leashFor("auto")).toEqual({ visualOnly: false, approval: { maxFiles: 20 } });
  });

  it("parseRunLeash: a mode, or the controls' shape; anything else throws with the reason", () => {
    expect(parseRunLeash(undefined)).toBeUndefined();
    expect(parseRunLeash(null)).toBeUndefined();
    expect(parseRunLeash("auto")).toEqual(leashFor("auto"));
    expect(parseRunLeash({ visualOnly: false })).toEqual({ visualOnly: false });
    expect(parseRunLeash({ approval: { maxFiles: 2 } })).toEqual({ approval: { maxFiles: 2 } });
    expect(() => parseRunLeash({ approval: {} })).toThrow(/mode must be/);
    expect(() => parseRunLeash("yolo")).toThrow(/mode must be/);
    expect(() => parseRunLeash(["auto"])).toThrow(/mode must be/);
    expect(() => parseRunLeash({ scope: "screen" })).toThrow(/mode must be/);
    expect(() => parseRunLeash({ visualOnly: "no" })).toThrow(/mode must be/);
    expect(() => parseRunLeash({ approval: { maxFiles: 1001 } })).toThrow(/mode must be/);
    expect(() => parseRunLeash({ approval: { newDependencies: false } })).toThrow(/mode must be/);
  });

  it("applyLeash: only the fields it names change; locks, scope and the other ask-first rules stay the project's", () => {
    const project = {
      ...DEFAULT_CONTROLS,
      scope: "element" as const,
      locks: ["src/A.tsx:3"],
      approval: { maxFiles: 9, newDependencies: false, lockedElements: true },
    };
    expect(applyLeash(project, undefined)).toBe(project);
    expect(applyLeash(project, leashFor("ask"))).toEqual({
      ...project,
      visualOnly: true,
      approval: { maxFiles: 0, newDependencies: false, lockedElements: true },
    });
    expect(applyLeash(project, { visualOnly: false })).toEqual({ ...project, visualOnly: false });
    expect(project.approval.maxFiles).toBe(9);
  });
});

describe("writeHouseRules", () => {
  it("writes .inspa/rules.md, reads back, and an empty text means no rules", () => {
    expect(writeHouseRules(dir, "- Use tokens.\r\n- Allow `2px`\r\n")).toMatchObject({ allow: ["2px"] });
    expect(readFileSync(path.join(dir, HOUSE_RULES_FILE), "utf8")).toBe("- Use tokens.\n- Allow `2px`\n");
    expect(writeHouseRules(dir, "  ")).toBeUndefined();
    expect(readHouseRules(dir)).toBeUndefined();
    expect(() => writeHouseRules(dir, 3)).toThrow(/text/);
  });

  it("replaces .inspa/rules.md in one step and leaves no temp file (#239)", () => {
    writeHouseRules(dir, "- Use tokens.");
    const old = path.join(dir, "old-rules.md");
    linkSync(path.join(dir, HOUSE_RULES_FILE), old);
    writeHouseRules(dir, "- Use spacing tokens.");
    expect(readFileSync(old, "utf8")).toBe("- Use tokens.\n");
    expect(readFileSync(path.join(dir, HOUSE_RULES_FILE), "utf8")).toBe("- Use spacing tokens.\n");
    expect(readdirSync(path.dirname(path.join(dir, HOUSE_RULES_FILE)))).toEqual([path.basename(HOUSE_RULES_FILE)]);
  });
});
