/**
 * The project's skills for the composer's / list (E10 CM-3b): `GET /api/skills` →
 * `{ skills: [{ name, description, source }] }`. `project` skills are the folders of `.claude/skills/`,
 * `.agents/skills/` and `.codex/skills/` that hold a `SKILL.md`; `team` skills are the same under `inspa/extensions/`
 * (`listSkills`). Read-only.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { listSkills } from "@inspa/core";
import { sendJson } from "./http.js";

export function createSkillsApi(root: string) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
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
