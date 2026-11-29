/** House rules (#1380): `.inspa/rules.md` in every edit prompt and in the Design Check. */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyHouseRules,
  buildEditPrompt,
  describeHouseRules,
  ensureScratchDir,
  FakeAgent,
  HOUSE_RULES_FILE,
  houseRulesFile,
  MAX_HOUSE_RULES_CHARS,
  parseAllowedValues,
  parseHouseRules,
  readHouseRules,
  runEdit,
  VISUAL_ONLY_RULE,
  WORKSPACE_RULES_FILE,
  writeHouseRules,
  type AgentAdapter,
  type EditTask,
} from "./index.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();
const writeRules = (text: string) => {
  mkdirSync(path.join(dir, ".inspa"), { recursive: true });
  writeFileSync(path.join(dir, HOUSE_RULES_FILE), text);
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-rules-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("readHouseRules", () => {
  it("is undefined when the file is missing or empty", () => {
    expect(readHouseRules(dir)).toBeUndefined();
    writeRules("  \n\n");
    expect(readHouseRules(dir)).toBeUndefined();
  });

  it("reads the text and the allowed values", () => {
    writeRules("# House rules\n\n- Buttons are always `<Button>`.\n- Allow `1px` and `#FFFFFF` for hairlines.\n");
    expect(readHouseRules(dir)).toEqual({
      file: ".inspa/rules.md",
      text: "# House rules\n\n- Buttons are always `<Button>`.\n- Allow `1px` and `#FFFFFF` for hairlines.",
      truncated: false,
      allow: ["1px", "#ffffff"],
    });
  });

  it("caps the text for the prompt but still reads every allowed value", () => {
    const rules = parseHouseRules(`${"x".repeat(MAX_HOUSE_RULES_CHARS + 50)}\n- Allow \`3px\`\n`)!;
    expect(rules.truncated).toBe(true);
    expect(rules.text).toHaveLength(MAX_HOUSE_RULES_CHARS);
    expect(rules.allow).toEqual(["3px"]);
  });
});

describe("house rules in the design workspace (#27)", () => {
  const writeWorkspaceRules = (text: string) => {
    mkdirSync(path.join(dir, "inspa"), { recursive: true });
    writeFileSync(path.join(dir, WORKSPACE_RULES_FILE), text);
  };

  it("reads inspa/rules.md first", () => {
    writeRules("- Allow `1px` (old place)\n");
    writeWorkspaceRules("- Allow `2px` (workspace)\n");
    expect(WORKSPACE_RULES_FILE).toBe("inspa/rules.md");
    expect(houseRulesFile(dir)).toBe("inspa/rules.md");
    expect(readHouseRules(dir)).toMatchObject({ file: "inspa/rules.md", allow: ["2px"] });
  });

  it("falls back to .inspa/rules.md when inspa/rules.md does not exist", () => {
    mkdirSync(path.join(dir, "inspa")); // a workspace without rules still falls back
    writeRules("- Allow `1px`\n");
    expect(houseRulesFile(dir)).toBe(".inspa/rules.md");
    expect(readHouseRules(dir)).toMatchObject({ file: ".inspa/rules.md", allow: ["1px"] });
  });

  it("an empty inspa/rules.md means no rules, not the old file", () => {
    writeRules("- Allow `1px`\n");
    writeWorkspaceRules("");
    expect(readHouseRules(dir)).toBeUndefined();
  });

  it("writes to the file in effect, so the next read sees what was saved", () => {
    expect(writeHouseRules(dir, "- Allow `3px`")).toMatchObject({ file: ".inspa/rules.md" });
    expect(readFileSync(path.join(dir, ".inspa", "rules.md"), "utf8")).toBe("- Allow `3px`\n");
    writeWorkspaceRules("- Allow `2px`\n");
    expect(writeHouseRules(dir, "- Allow `4px`")).toMatchObject({ file: "inspa/rules.md", allow: ["4px"] });
    expect(readFileSync(path.join(dir, "inspa", "rules.md"), "utf8")).toBe("- Allow `4px`\n");
    expect(readFileSync(path.join(dir, ".inspa", "rules.md"), "utf8")).toBe("- Allow `3px`\n");
    expect(readHouseRules(dir)).toMatchObject({ allow: ["4px"] });
  });
});

describe("parseAllowedValues", () => {
  it("only reads list items that start with Allow", () => {
    const text = [
      "We allow `9px` in prose, which is not a rule.",
      "- allow `1px`",
      "* Allow `2px`, `2px` and `#eee`",
      "1. Allow `0.5rem` in tables",
      "- Never allow `7px`",
      "- Allowance: `8px`",
    ].join("\n");
    expect(parseAllowedValues(text)).toEqual(["1px", "2px", "#eee", "0.5rem"]);
  });
});

describe("applyHouseRules", () => {
  const findings = [
    { file: "a.css", line: 1, kind: "spacing", value: "1px" },
    { file: "a.css", line: 2, kind: "color", value: "#FFFFFF" },
    { file: "a.css", line: 3, kind: "color", value: "#ff0000" },
  ];

  it("drops the findings whose value is allowed, case-insensitively", () => {
    expect(applyHouseRules(findings, { allow: ["1px", "#ffffff"] })).toEqual([findings[2]]);
  });

  it("keeps everything without rules", () => {
    expect(applyHouseRules(findings, undefined)).toEqual(findings);
    expect(applyHouseRules(findings, { allow: [] })).toEqual(findings);
  });
});

describe("house rules in the edit prompt", () => {
  const task: EditTask = { prompt: "make it pop", context: { target: { file: "src/App.tsx", line: 7 } } };

  it("adds only the Visual only rule when the team has no rules, and nothing with it off", () => {
    expect(describeHouseRules(undefined)).toEqual(["", ...VISUAL_ONLY_RULE]);
    expect(describeHouseRules("  ", false)).toEqual([]);
    expect(describeHouseRules(undefined, false)).toEqual([]);
    expect(buildEditPrompt(task)).not.toContain("House rules");
  });

  it("an edit prompt carries the Visual only rule by default, and not when visualOnly is false (#239)", () => {
    const on = buildEditPrompt(task);
    expect(on).toContain("Visual only (inspa's built-in house rule for this project)");
    expect(on).toContain("classNames and the class strings in cn() / clsx(), inline styles");
    expect(on).toContain("Do not change behaviour: no new or changed hooks");
    expect(on).toContain('"Behaviour change"');
    expect(buildEditPrompt({ ...task, visualOnly: true })).toBe(on);
    const off = buildEditPrompt({ ...task, visualOnly: false });
    expect(off).not.toContain("Visual only");
    expect(off).not.toContain("Behaviour change");
    // The team's own rules still follow it, and stay when it is off.
    const both = buildEditPrompt({ ...task, rules: "- Buttons are always <Button>." });
    expect(both.indexOf("Visual only")).toBeLessThan(both.indexOf("House rules for this project"));
    expect(buildEditPrompt({ ...task, rules: "- Buttons are always <Button>.", visualOnly: false })).toContain("- Buttons are always <Button>.");
    // A follow-up in a warm session carries it too.
    expect(buildEditPrompt(task, { followUp: { tokensChanged: false } })).toContain("Visual only");
  });

  it("puts the rules before the reply shape", () => {
    const prompt = buildEditPrompt({ ...task, rules: "- Buttons are always <Button>." });
    expect(prompt).toContain("House rules for this project (from .inspa/rules.md, written by the team).");
    expect(prompt).toContain("- Buttons are always <Button>.");
    expect(prompt.indexOf("House rules")).toBeLessThan(prompt.indexOf("When done, reply in this shape:"));
  });
});

describe("house rules in an edit (runEdit)", () => {
  beforeEach(() => {
    cpSync(FIXTURE, dir, { recursive: true });
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  });

  const selection = { src: "src/App.tsx:7:7", component: "App" };

  it("hands the rules to the agent with the task", async () => {
    writeRules("- Cards never get a shadow.\n");
    const seen: EditTask[] = [];
    const agent: AgentAdapter = {
      name: "spy",
      run: async (task) => {
        seen.push(task);
        return { changedFiles: [], summary: "nothing" };
      },
    };
    await runEdit({ root: dir, selection, prompt: "make it pop", agent }).result;
    expect(seen[0]!.rules).toBe("- Cards never get a shadow.");
    expect(buildEditPrompt(seen[0]!)).toContain("- Cards never get a shadow.");
  });

  it("sends no rules when the project has none", async () => {
    const seen: EditTask[] = [];
    const agent: AgentAdapter = { name: "spy", run: async (task) => (seen.push(task), { changedFiles: [], summary: "nothing" }) };
    await runEdit({ root: dir, selection, prompt: "make it pop", agent }).result;
    expect("rules" in seen[0]!).toBe(false);
  });

  it("the Design Check after the edit skips values the rules allow", async () => {
    const flagged = await runEdit({ root: dir, selection, prompt: "make it pop", agent: new FakeAgent() }).result;
    const values = flagged.type === "done" ? (flagged.findings ?? []).map((f) => f.value) : [];
    expect(values.length).toBeGreaterThan(0);

    git("checkout", "-q", "--", ".");
    writeRules(`${values.map((v) => `- Allow \`${v}\` (the fake agent's colour)`).join("\n")}\n`);
    const allowed = await runEdit({ root: dir, selection, prompt: "make it pop", agent: new FakeAgent() }).result;
    expect(allowed).toMatchObject({ type: "done", findings: [] });
  });

  it("flags a fake edit that adds a sort as a behaviour change; its usual edit has no flag (#239)", async () => {
    const plain = await runEdit({ root: dir, selection, prompt: "make it pop", agent: new FakeAgent() }).result;
    expect(plain.type).toBe("done");
    expect(plain.type === "done" && "behaviourChange" in plain).toBe(false);

    git("checkout", "-q", "--", ".");
    const sorted = await runEdit({ root: dir, selection, prompt: "overdue first fake:sort", agent: new FakeAgent() }).result;
    expect(sorted).toMatchObject({ type: "done", files: ["src/App.tsx"] });
    const flag = sorted.type === "done" ? sorted.behaviourChange : undefined;
    expect(flag?.reasons).toEqual([expect.stringMatching(/^src\/App\.tsx: sorting\/logic: "const fakeOverdueFirst = /)]);
    expect(readFileSync(path.join(dir, "src/App.tsx"), "utf8")).toContain("const fakeOverdueFirst = (rows: Array<{ overdue?: boolean }>) =>");
  });
});

describe("the scratch folder's .gitignore", () => {
  it("keeps .inspa/ out of git except rules.md, which the team commits", async () => {
    execFileSync("git", ["init", "--quiet", dir]);
    await ensureScratchDir(dir);
    writeRules("- Use tokens.\n");
    writeFileSync(path.join(dir, ".inspa", "lock"), "{}");
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: dir, encoding: "utf8" });
    expect(status.trim()).toBe("?? .inspa/rules.md");
  });
});
