import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkToolUse, EditGuard } from "./claude-tools.js";
import { buildEditPlanPrompt } from "./edit-plan.js";
import { buildOpenPlanPrompt } from "./open-run.js";
import { buildPlanPrompt, planVariants } from "./plan.js";
import { buildEditPrompt } from "./prompt.js";
import { describeSkill, listSkills, MAX_SKILL_CHARS, parseSkill, pickedSkill, skillAnswer } from "./skills.js";

let root: string;
const skill = (dir: string, front: string, body: string) => {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, dir, "SKILL.md"), `---\n${front}\n---\n\n${body}\n`);
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-skills-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/App.tsx"), "export const App = () => <div />;\n");
  skill(".claude/skills/brand", "name: brand\ndescription: Our look", "Buttons are round.");
  skill(".claude/skills/forms", "name: Form rules\ndescription: Forms\nallowed-tools: Bash, Write", "Labels go above.");
  skill(".codex/skills/brand", "name: brand\ndescription: The Codex copy", "Codex copy.");
  skill(".agents/skills/type", "name: type\ndescription: Type", "Two sizes.");
  skill("inspa/extensions/voice", 'name: "voice"\ndescription: How we write', "Plain words.");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const context = { target: { file: "src/App.tsx", line: 1 } };
const asked = (name: string) => `Use the "${name}" skill: make it calmer`;

describe("listSkills", () => {
  it("lists every agent's folder, then the team's, a name once", () => {
    expect(listSkills(root)).toEqual([
      { name: "brand", description: "Our look", source: "project", dir: ".claude/skills/brand" },
      { name: "Form rules", description: "Forms", source: "project", dir: ".claude/skills/forms" },
      { name: "type", description: "Type", source: "project", dir: ".agents/skills/type" },
      { name: "voice", description: "How we write", source: "team", dir: "inspa/extensions/voice" },
    ]);
    expect(listSkills(join(root, "src"))).toEqual([]);
  });

  it("leaves out a SKILL.md that is a link to some other file", () => {
    writeFileSync(join(root, "private.txt"), "not a skill");
    mkdirSync(join(root, ".claude/skills/sly"));
    symlinkSync(join(root, "private.txt"), join(root, ".claude/skills/sly/SKILL.md"));
    expect(pickedSkill(root, asked("sly"))).toBeUndefined();
  });

  it("an empty field is empty, not the next line", () => {
    expect(parseSkill("---\nname:\ndescription: Look\n---\nBody", "folder")).toEqual({ name: "folder", description: "Look" });
    expect(parseSkill("---\ndescription: >-\n  Over two\n  lines\nname: x\n---\nBody", "folder")).toEqual({ name: "x", description: "Over two lines" });
  });
});

describe("a picked skill", () => {
  it("is found in the request, also one inside Inspa's own instruction", () => {
    expect(pickedSkill(root, asked("voice"))).toEqual({ name: "voice", dir: "inspa/extensions/voice", text: "Plain words." });
    expect(pickedSkill(root, `Create a new screen in x.tsx: ${asked("Form rules")}`)?.text).toBe("Labels go above.");
    expect(pickedSkill(root, asked("gone"))).toBeUndefined();
    expect(pickedSkill(root, "make it calmer")).toBeUndefined();
  });

  it("is in the edit prompt and in every plan prompt", () => {
    const picked = pickedSkill(root, asked("voice"))!;
    const prompts = [
      buildEditPrompt({ prompt: asked("voice"), context, skill: picked }),
      buildEditPrompt({ prompt: asked("voice"), context, skill: picked }, { scopedFiles: ["src/App.tsx"] }),
      buildEditPrompt({ prompt: asked("voice"), context, skill: picked }, { followUp: { tokensChanged: false } }),
      buildEditPlanPrompt({ prompt: asked("voice"), context, skill: picked }),
      buildPlanPrompt({ prompt: asked("voice"), context, n: 3, skill: picked }),
      buildOpenPlanPrompt({ prompt: asked("voice"), openRun: { screens: [] }, skill: picked }),
    ];
    for (const p of prompts) expect(p).toContain("<skill>\nPlain words.\n</skill>");
    expect(buildEditPrompt({ prompt: "make it calmer", context })).not.toContain("<skill>");
  });

  it("reaches the planner of options", async () => {
    let got: unknown;
    const agent = { name: "x", run: async () => ({ changedFiles: [], summary: "" }), plan: async (req: { skill?: unknown }) => ((got = req.skill), "[]") };
    await planVariants({ agent, prompt: asked("brand"), context, n: 2, cwd: root });
    expect(got).toMatchObject({ name: "brand", text: "Buttons are round." });
  });

  it("is cut when it is very long, and says so", () => {
    skill(".claude/skills/long", "name: long", "x".repeat(MAX_SKILL_CHARS + 50));
    const text = describeSkill(pickedSkill(root, asked("long"))).join("\n");
    expect(text).toContain("The rest of this skill was left out");
    expect(text.length).toBeLessThan(MAX_SKILL_CHARS + 600);
  });
});

describe("Claude's Skill tool", () => {
  const scope = { tools: ["Read", "Edit"], files: ["src/App.tsx"] };
  const guard = (o: object = {}) => new EditGuard({ cwd: root, emit: () => {}, stopped: () => false, ...o });

  it("is answered with the skill's text, and is no refusal of the scoped run", () => {
    const g = guard({ scope });
    expect(g.preToolUse("Skill", { skill: "brand" })).toContain("Buttons are round.");
    expect(g.refused).toEqual([]);
    // By folder name, with the tools it lists: the text only.
    expect(guard().permit("Skill", { skill: "forms" })).toEqual({ behavior: "deny", message: expect.stringContaining("Labels go above.") as string });
  });

  it("gives a run no tool or file it did not have", () => {
    const g = guard({ scope });
    g.preToolUse("Skill", { skill: "forms" });
    expect(g.preToolUse("Bash", { command: "ls" })).toContain("scoped edit");
    expect(g.preToolUse("Write", { file_path: "src/New.tsx" })).toContain("scoped edit");
    expect(g.preToolUse("Edit", { file_path: "src/Other.tsx" })).toContain("not one of this scoped edit's files");
    const open = guard();
    open.permit("Skill", { skill: "forms" });
    expect(open.permit("Bash", { command: "ls" }).behavior).toBe("deny");
    expect(open.permit("Write", { file_path: "../out.txt" }).behavior).toBe("deny");
  });

  it("is still refused for a skill the project has not got, one only people start, and a guest", () => {
    skill(".claude/skills/ship", "name: ship\ndisable-model-invocation: true", "Ship it.");
    const g = guard({ scope });
    expect(g.preToolUse("Skill", { skill: "code-review" })).toContain("scoped edit");
    expect(g.refused).toEqual(["Skill"]);
    expect(skillAnswer({ skill: "ship" }, root)).toBeUndefined();
    const guest = checkToolUse("Skill", { skill: "brand" }, root, undefined, "guest");
    expect(guest).toMatchObject({ behavior: "deny", message: expect.not.stringContaining("Buttons") as string });
  });
});
