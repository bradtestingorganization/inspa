/**
 * The project's skills for the composer's / list (E10 CM-3b): `GET /api/skills` →
 * `{ skills: [{ name, description, source }] }`. `project` skills are the folders of `.claude/skills/` that hold a
 * `SKILL.md`; `team` skills are the same under `inspa/extensions/`. The name and description come from the file's
 * frontmatter (the folder's name when it has none). Read-only; nothing outside those two folders is read.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { sendJson } from "./http.js";

export interface SkillInfo {
  name: string;
  description: string;
  source: "project" | "team";
}

const SOURCES: ReadonlyArray<[SkillInfo["source"], string]> = [
  ["project", ".claude/skills"],
  ["team", "inspa/extensions"],
];

/** `name:` and `description:` from a SKILL.md's frontmatter (one line each, optionally quoted). */
export function parseSkill(
  text: string,
  fallback: string,
): { name: string; description: string } {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const field = (k: string) =>
    new RegExp(`^${k}:\\s*(.*)$`, "m")
      .exec(front)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "") ?? "";
  return { name: field("name") || fallback, description: field("description") };
}

export function listSkills(root: string): SkillInfo[] {
  const out: SkillInfo[] = [];
  for (const [source, dir] of SOURCES) {
    let names: string[];
    try {
      names = readdirSync(path.join(root, dir));
    } catch {
      continue;
    }
    for (const folder of names.sort()) {
      const file = path.join(root, dir, folder, "SKILL.md");
      try {
        if (!statSync(file).isFile()) continue;
        const s = parseSkill(readFileSync(file, "utf8"), folder);
        out.push({ ...s, description: s.description.slice(0, 200), source });
      } catch {
        // not a skill folder
      }
    }
  }
  return out;
}

export function createSkillsApi(root: string) {
  return async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> => {
    let p: string;
    try {
      p = new URL(req.url ?? "/", "http://x").pathname;
    } catch {
      return false;
    }
    if (p !== "/api/skills" || req.method !== "GET") return false;
    sendJson(res, 200, { skills: listSkills(root) });
    return true;
  };
}
