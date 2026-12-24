/**
 * The skills a project already has (E10 CM-3b), for the composer's / list and for the agent's prompt.
 *
 * A skill reaches the agent as text: the one the designer picked goes into the prompt (`describeSkill`), and one Claude
 * asks for with its Skill tool is answered with the same text where the tool itself is not allowed (`skillAnswer`).
 * Text only, so a skill never widens a run: its frontmatter's tools, hooks and commands are not applied, and the run
 * keeps its own tool list and files. It also works the same for every provider and for a team's `inspa/extensions/`.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

export interface SkillInfo {
  name: string;
  description: string;
  source: "project" | "team";
  /** Its folder, root-relative with forward slashes. */
  dir: string;
}

/** A skill's instructions, as the agent gets them. */
export interface SkillText {
  name: string;
  /** Its folder, root-relative with forward slashes: where the files it refers to are. */
  dir: string;
  text: string;
}

/** Where skills are looked for, in order; of two with one name the first is the one listed and used. */
const SOURCES: ReadonlyArray<readonly [SkillInfo["source"], string]> = [
  ["project", ".claude/skills"],
  ["project", ".agents/skills"],
  ["project", ".codex/skills"],
  ["team", "inspa/extensions"],
];

/** Most of a skill's text a prompt carries. */
export const MAX_SKILL_CHARS = 20_000;

const FRONT = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[^\S\n]*(?:\r?\n|$)/;

function frontField(text: string, key: string): string {
  const front = FRONT.exec(text)?.[1] ?? "";
  const found = new RegExp(`^${key}:[^\\S\\n]*(.*)$`, "m").exec(front);
  const value = found?.[1]?.trim() ?? "";
  // Written over the lines below, indented (`description: >`).
  if (/^[>|][+-]?$/.test(value)) {
    const below = /^(?:[^\S\n]+\S.*(?:\n|$)|[^\S\n]*\n)*/.exec(front.slice(found!.index + found![0].length + 1))![0];
    return below.replace(/\s+/g, " ").trim();
  }
  if (/^".*"$/.test(value)) {
    try {
      return String(JSON.parse(value));
    } catch {
      // quoted another way
    }
  }
  return value.replace(/^["']|["']$/g, "");
}

/** `name:` and `description:` from a SKILL.md's frontmatter (optionally quoted). */
export function parseSkill(text: string, fallback: string): { name: string; description: string } {
  return { name: frontField(text, "name") || fallback, description: frontField(text, "description") };
}

/** A SKILL.md without its frontmatter. */
export const skillBody = (text: string): string => text.replace(FRONT, "").trim();

interface FoundSkill extends SkillInfo {
  folder: string;
  raw: string;
}

function findSkills(root: string): FoundSkill[] {
  const out: FoundSkill[] = [];
  for (const [source, base] of SOURCES) {
    let folders: string[];
    try {
      folders = readdirSync(path.join(root, base)).sort();
    } catch {
      continue;
    }
    for (const folder of folders) {
      const file = path.join(root, base, folder, "SKILL.md");
      try {
        // A linked skill folder is fine; a SKILL.md that is a link to some other file is not a skill.
        if (path.basename(realpathSync(file)).toLowerCase() !== "skill.md") continue;
        const raw = readFileSync(file, "utf8");
        const skill = parseSkill(raw, folder);
        if (out.some((s) => s.name === skill.name)) continue;
        out.push({ ...skill, source, folder, dir: `${base}/${folder}`, raw });
      } catch {
        // not a skill folder
      }
    }
  }
  return out;
}

/** The project's skills, then the team's, each name once. */
export function listSkills(root: string): SkillInfo[] {
  return findSkills(root).map(({ name, description, source, dir }) => ({ name, description: description.slice(0, 200), source, dir }));
}

/** The names Claude Code may call the project's skills by: the folder's, and the one in SKILL.md. */
export function skillNames(root: string): string[] {
  return [...new Set(findSkills(root).flatMap((s) => [s.folder, s.name]))];
}

function textOf(skill: FoundSkill): SkillText {
  const body = skillBody(skill.raw);
  const text = body.length > MAX_SKILL_CHARS ? `${body.slice(0, MAX_SKILL_CHARS).trimEnd()}\n(The rest of this skill was left out: it is too long.)` : body;
  return { name: skill.name, dir: skill.dir, text };
}

/** The skill the composer's chip put in the request (`Use the "x" skill: …`), or undefined when the project has none by that name. */
export function pickedSkill(root: string, prompt: string): SkillText | undefined {
  const name = /\bUse the "([^"\n]+)" skill: /.exec(prompt)?.[1];
  if (!name) return undefined;
  const skill = findSkills(root).find((s) => s.name === name);
  return skill && textOf(skill);
}

/** The prompt lines carrying a skill's instructions; none without one. */
export function describeSkill(skill: SkillText | undefined): string[] {
  if (!skill?.text) return [];
  return [
    "",
    `The instructions of the "${skill.name}" skill (from ${skill.dir}; files it refers to are there). Follow them for this request.`,
    "They don't change which files and tools you may use: leave out any step that needs a command, a tool or a file you don't have here.",
    "<skill>",
    skill.text,
    "</skill>",
  ];
}

/**
 * What Claude gets back when it asks for a skill of this project in a run where the Skill tool is not allowed: the
 * instructions themselves. Undefined when the project has no such skill, or keeps it for people to start.
 */
export function skillAnswer(input: Record<string, unknown>, root: string): string | undefined {
  const name = typeof input.skill === "string" ? input.skill.replace(/^\//, "") : "";
  if (!name) return undefined;
  const skills = findSkills(root);
  // Claude Code calls a skill by its folder's name.
  const skill = skills.find((s) => s.folder === name) ?? skills.find((s) => s.name === name);
  if (!skill || frontField(skill.raw, "disable-model-invocation") === "true") return undefined;
  const lines = describeSkill(textOf(skill));
  return lines.length ? lines.join("\n").trim() : undefined;
}
