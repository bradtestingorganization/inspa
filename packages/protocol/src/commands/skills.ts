/**
 * Commands: the project's skills (cli `skills-api.ts`). Every write is one step in History. Refusals are
 * {@link ErrorReplySchema}: 409 `busy`, 422 when it can't be done, in plain words.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

const Text = z.string().trim().min(1);
const Written = z.object({ ok: z.literal(true), message: z.string(), files: z.array(z.string()) });
/** A repository on GitHub, `owner/repo`. */
const From = Text;

export const skillsCommand = defineCommand({
  name: "project.skills",
  group: "project",
  method: "GET",
  path: "/api/skills",
  summary: "The skills of the project and its team, each with its folder.",
  request: NoRequestSchema,
  response: z.object({ skills: z.array(z.object({ name: z.string(), description: z.string(), source: z.enum(["project", "team"]), dir: z.string() })) }),
});

export const skillTextCommand = defineCommand({
  name: "project.skill-text",
  group: "project",
  method: "GET",
  path: "/api/skills/text",
  summary: "What a skill of the project tells the agent.",
  request: z.object({ dir: Text }),
  response: z.object({ text: z.string() }),
});

export const findSkillsCommand = defineCommand({
  name: "project.skill-find",
  group: "project",
  method: "GET",
  path: "/api/skills/find",
  summary: "Skills that can be added: a search of skills.sh, or those of the repository `q` links to.",
  request: z.object({ q: z.string() }),
  response: z.object({
    skills: z.array(z.object({ name: z.string(), from: From, path: z.string().optional(), ref: z.string().optional(), installs: z.number().optional() })),
  }),
});

export const lookAtSkillCommand = defineCommand({
  name: "project.skill-look",
  group: "project",
  method: "GET",
  path: "/api/skills/look",
  summary: "Read a skill before adding it; `rev` is the version that was read.",
  request: z.object({ from: From, name: z.string().optional(), path: z.string().optional(), ref: z.string().optional() }),
  response: z.object({ name: z.string(), description: z.string(), text: z.string(), files: z.number(), path: z.string(), rev: z.string() }),
});

export const addSkillCommand = defineCommand({
  name: "project.skill-add",
  group: "project",
  method: "POST",
  path: "/api/skills/add",
  summary: "Copy the version of a skill that was read into `.claude/skills`.",
  request: z.object({ from: From, path: z.string(), rev: Text, ref: z.string().optional() }),
  response: Written,
});

export const saveSkillCommand = defineCommand({
  name: "project.skill-save",
  group: "project",
  method: "POST",
  path: "/api/skills/save",
  summary: "Write a skill, or change the one in `dir`.",
  request: z.object({ dir: z.string().optional(), name: Text, description: Text, text: Text }),
  response: Written,
});

export const removeSkillCommand = defineCommand({
  name: "project.skill-remove",
  group: "project",
  method: "POST",
  path: "/api/skills/remove",
  summary: "Take a skill out of the project.",
  request: z.object({ dir: Text }),
  response: Written,
});

/** The skill commands, for `COMMANDS`. */
export const skillCommands = [
  skillsCommand,
  skillTextCommand,
  findSkillsCommand,
  lookAtSkillCommand,
  addSkillCommand,
  saveSkillCommand,
  removeSkillCommand,
];
