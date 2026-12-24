/**
 * The project's skills: the composer's / list (E10 CM-3b), and the page where they are read, added and removed.
 *
 *   GET  /api/skills                          → { skills: [{ name, description, source, dir }] } (`listSkills`)
 *   GET  /api/skills/text?dir=                → { text }: its instructions, without the name and description on top
 *   GET  /api/skills/find?q=                  → { skills }: from skills.sh, or the skills of the repository `q` links to
 *   GET  /api/skills/look?from=&name=[&path=][&ref=] → { name, description, text, files, path, rev }
 *   POST /api/skills/add { from, path, rev, ref? }   → { message }: copied into `.claude/skills`
 *   POST /api/skills/save { dir?, name, description, text } → { message }: the person's own, new or changed
 *   POST /api/skills/remove { dir }           → { message }
 *
 * Every write is one step in History, undone like any other. Writes answer 409 while another edit runs. A skill's text
 * is shown before it is added: anyone can publish one, and the agent follows it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { listSkills, parseSkill, resolveInsideRoot, skillBody } from "@inspa/core";
import type { EditApiOptions } from "./edit-api.js";
import { stepRecorder } from "./edit-routes/record-step.js";
import { readJsonBody, sendJson } from "./http.js";
import { failure } from "./scope-refusal.js";
import { MarketError, pickSkill, searchSkills, skillLink, withRepo, type MarketDeps } from "./skill-market.js";

const PREFIX = "/api/skills";
/** Where a skill is added: Claude Code reads the same folder. */
const HOME = ".claude/skills";
const MAX_TEXT = 200_000;

class Refused extends Error {}

const folderName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** The files under `dir`, root-relative with forward slashes. */
function filesIn(root: string, dir: string): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    return e.isDirectory() ? filesIn(root, rel) : [rel];
  });
}

export function createSkillsApi(opts: EditApiOptions, deps: MarketDeps = {}) {
  const { root } = opts;
  const step = stepRecorder(opts);

  /** One of the project's skills, by its folder. */
  const mine = (dir: unknown) => {
    const skill = listSkills(root).find((s) => s.dir === dir);
    if (!skill) throw new Refused("That skill isn't in the project any more.");
    return skill;
  };
  const skillFile = (dir: string) => {
    const name = readdirSync(path.join(root, dir)).find((f) => f.toLowerCase() === "skill.md");
    return `${dir}/${name ?? "SKILL.md"}`;
  };
  /** The folder a new skill goes in. */
  const place = (name: string): string => {
    const folder = folderName(name);
    if (!folder) throw new Refused("Give the skill a name with letters or numbers in it.");
    const dir = `${HOME}/${folder}`;
    if (existsSync(resolveInsideRoot(root, dir)) || listSkills(root).some((s) => s.name === name))
      throw new Refused(`This project already has a skill called "${name}".`);
    return dir;
  };

  const post = async (req: IncomingMessage, res: ServerResponse, what: string): Promise<void> => {
    const raw = await readJsonBody(req, { maxBytes: 512 * 1024 });
    const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const text = (key: string, missing: string): string => {
      const v = b[key];
      if (typeof v !== "string" || !v.trim()) throw new Refused(missing);
      return v.trim();
    };
    if (what === "add") {
      const link = { from: text("from", "Say which skill."), ...(typeof b.ref === "string" ? { ref: b.ref } : {}) };
      const folder = typeof b.path === "string" ? b.path : "";
      const files = await withRepo(
        link,
        (shop) => {
          if (shop.rev !== b.rev) throw new Refused("This skill was changed a moment ago. Look at it again, then add it.");
          return shop.files(folder);
        },
        deps,
      );
      const main = files.find((f) => f.path.toLowerCase() === "skill.md")!;
      const { name } = parseSkill(String(main.data), folder.split("/").pop() || link.from.split("/")[1]!);
      return step(res, undefined, async () => {
        const dir = place(name);
        const written: string[] = [];
        try {
          for (const f of files) {
            const rel = `${dir}/${f === main ? "SKILL.md" : f.path}`;
            const file = resolveInsideRoot(root, rel);
            await mkdir(path.dirname(file), { recursive: true });
            await writeFile(file, f.data);
            written.push(rel);
          }
        } catch (e) {
          await rm(resolveInsideRoot(root, dir), { recursive: true, force: true });
          throw e;
        }
        return { kind: "manual", message: `Added the skill ${name}`, files: written };
      });
    }
    if (what === "save") {
      const name = text("name", "Give the skill a name.").replace(/\s+/g, " ");
      const about = text("description", "Say when the agent should use it.").replace(/\s+/g, " ");
      const body = text("text", "Write what the agent should do.");
      if (/["\n]/.test(name) || name.length > 80) throw new Refused("Use a shorter name, without quotes.");
      if (body.length > MAX_TEXT) throw new Refused("That is too long for a skill.");
      const was = b.dir === undefined ? undefined : mine(b.dir);
      return step(res, undefined, async () => {
        const rel = was ? skillFile(was.dir) : `${place(name)}/SKILL.md`;
        const file = resolveInsideRoot(root, rel);
        // What else its top says (a license, its tools) stays.
        const front = was ? /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, "utf8"))?.[1] : undefined;
        const rest = (front ?? "").replace(/^(name|description):.*(?:\r?\n[^\S\n]+.*)*(?:\r?\n|$)/gm, "").trim();
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(about)}\n${rest ? `${rest}\n` : ""}---\n\n${body}\n`);
        return { kind: "manual", message: `${was ? "Changed" : "Added"} the skill ${name}`, files: [rel] };
      });
    }
    if (what === "remove") {
      const skill = mine(b.dir);
      return step(res, undefined, async () => {
        const files = filesIn(root, skill.dir);
        await rm(resolveInsideRoot(root, skill.dir), { recursive: true });
        return { kind: "manual", message: `Removed the skill ${skill.name}`, files };
      });
    }
    sendJson(res, 404, { error: "not found" });
  };

  const get = async (req: IncomingMessage, res: ServerResponse, what: string): Promise<void> => {
    const query = new URL(req.url ?? "/", "http://x").searchParams;
    if (what === "") return sendJson(res, 200, { skills: listSkills(root) });
    if (what === "text") return sendJson(res, 200, { text: skillBody(readFileSync(path.join(root, skillFile(mine(query.get("dir")).dir)), "utf8")) });
    if (what === "find") {
      const q = query.get("q") ?? "";
      const link = skillLink(q);
      if (!link) return sendJson(res, 200, { skills: await searchSkills(q, deps.fetch) });
      const skills = await withRepo(
        link,
        async (shop) => {
          const one = link.name || link.path !== undefined ? await pickSkill(shop, link) : undefined;
          const list = one === undefined ? shop.skills : shop.skills.filter((s) => s.path === one);
          if (!list.length) throw new MarketError(`${link.from} has no skills in it.`);
          return list.map((s) => ({ ...s, ...(link.ref ? { ref: link.ref } : {}) }));
        },
        deps,
      );
      return sendJson(res, 200, { skills });
    }
    if (what === "look") {
      const from = query.get("from") ?? "";
      const [name, at, ref] = [query.get("name"), query.get("path"), query.get("ref")];
      const link = { from, ...(name ? { name } : {}), ...(at !== null ? { path: at } : {}), ...(ref ? { ref } : {}) };
      const found = await withRepo(
        link,
        async (shop) => {
          const folder = await pickSkill(shop, link);
          if (folder === undefined) throw new MarketError("That skill isn't there any more.");
          const files = await shop.files(folder);
          const raw = String(files.find((f) => f.path.toLowerCase() === "skill.md")!.data);
          const about = parseSkill(raw, folder.split("/").pop() || from.split("/")[1]!);
          return { ...about, text: skillBody(raw), files: files.length - 1, path: folder, rev: shop.rev };
        },
        deps,
      );
      return sendJson(res, 200, found);
    }
    sendJson(res, 404, { error: "not found" });
  };

  return (req: IncomingMessage, res: ServerResponse, at: string): boolean => {
    if (at !== PREFIX && !at.startsWith(`${PREFIX}/`)) return false;
    const what = at.slice(PREFIX.length + 1);
    const work = req.method === "GET" ? get(req, res, what) : req.method === "POST" ? post(req, res, what) : undefined;
    if (!work) {
      res.writeHead(405, { allow: "GET, POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Use GET or POST" }));
      return true;
    }
    work.catch((e: unknown) => {
      if (res.headersSent) return;
      if (e instanceof Refused || e instanceof MarketError) return sendJson(res, 422, { error: e.message });
      sendJson(res, ...failure(e, { error: (e as Error).message }));
    });
    return true;
  };
}
