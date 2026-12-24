/**
 * Skills from elsewhere: a search of skills.sh, and the skills of a repository on GitHub, read with the git that is on
 * this computer (so a private repository works too, with the person's own sign-in). Nothing here writes to the project.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseSkill } from "@inspa/core";

const SEARCH = "https://skills.sh/api/search";
/** What is shown before anything is typed. */
const FIRST_SEARCH = "design";
/** Most of a skill that is copied into a project. */
const MAX_FILES = 200;
const MAX_BYTES = 5 * 1024 * 1024;

/** Said to the person as it is. */
export class MarketError extends Error {}

/** A skill that can be added. */
export interface FoundSkill {
  name: string;
  /** `owner/repo` on GitHub. */
  from: string;
  /** Its folder there; unknown until the repository is read. */
  path?: string;
  description?: string;
  installs?: number;
}

/** Where a pasted link points. */
export interface SkillLink {
  from: string;
  ref?: string;
  /** Its folder. */
  path?: string;
  name?: string;
}

const REPO = /^[A-Za-z0-9][\w.-]*\/(?!\.{1,2}$)[\w.-]+$/;

/** A GitHub or skills.sh link, `owner/repo`, or the command a skill's page gives; undefined for words to search. */
export function skillLink(text: string): SkillLink | undefined {
  const t = text
    .trim()
    .replace(/^npx\s+(?:-y\s+)?skills?\s+add\s+/, "")
    .trim();
  const [address = "", ...rest] = t.split(/\s+/);
  const flag = rest.findIndex((w) => w === "--skill" || w === "-s");
  if (rest.length && flag < 0) return undefined;
  const name = flag >= 0 ? rest[flag + 1] : undefined;
  const site = /^(?:https?:\/\/)?(?:www\.)?(github\.com|skills\.sh)\//i.exec(address);
  const parts = address
    .slice(site?.[0].length ?? 0)
    .replace(/[?#].*$/, "")
    .split("/")
    .filter(Boolean);
  if (!site && parts.length < 2) return undefined;
  const from = parts
    .slice(0, 2)
    .join("/")
    .replace(/\.git$/, "");
  if (!REPO.test(from)) return undefined;
  const more = parts.slice(2);
  if (site?.[1]!.toLowerCase() === "github.com") {
    if (more[0] !== "tree" && more[0] !== "blob") return { from, ...(name ? { name } : {}) };
    const folder = more
      .slice(2)
      .join("/")
      .replace(/\/?SKILL\.md$/i, "");
    return { from, ...(more[1] ? { ref: more[1] } : {}), ...(folder ? { path: folder } : {}), ...(name ? { name } : {}) };
  }
  const last = name ?? more[0];
  return { from, ...(last ? { name: last } : {}) };
}

/** The skills people use most for `query`. */
export async function searchSkills(query: string, get: typeof fetch = fetch): Promise<FoundSkill[]> {
  const q = query.trim() || FIRST_SEARCH;
  if (q.length < 2) return [];
  let body: { skills?: Array<Record<string, unknown>> };
  try {
    const res = await get(`${SEARCH}?q=${encodeURIComponent(q.slice(0, 100))}&limit=30`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(String(res.status));
    body = (await res.json()) as typeof body;
  } catch {
    throw new MarketError("Can't reach skills.sh right now. Try again, or paste a link to a skill on GitHub.");
  }
  return (body.skills ?? []).flatMap((s) => {
    const from = String(s.source ?? "");
    const name = String(s.skillId ?? "");
    // Some are kept on a website of their own, which has no files to read here.
    if (!REPO.test(from) || !name) return [];
    return [{ name, from, ...(typeof s.installs === "number" ? { installs: s.installs } : {}) }];
  });
}

const git = (cwd: string, args: string[]): Promise<Buffer> =>
  new Promise((done, fail) => {
    execFile(
      "git",
      args,
      { cwd, encoding: "buffer", timeout: 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (e, out) => (e ? fail(e) : done(out)),
    );
  });

/** One file of a skill, its path within the skill's folder. */
export interface SkillFile {
  path: string;
  data: Buffer;
}

export interface SkillShop {
  /** The commit that was read: `files` can ask for the same one. */
  rev: string;
  skills: Array<FoundSkill & { path: string }>;
  /** A skill's SKILL.md. */
  text(folder: string): Promise<string>;
  files(folder: string): Promise<SkillFile[]>;
}

export interface MarketDeps {
  fetch?: typeof fetch;
  /** Where a repository is cloned from. Default: GitHub. */
  address?: (from: string) => string;
}

/** Reads the skills of a repository, and puts what it fetched away when `use` is done. */
export async function withRepo<T>(link: SkillLink, use: (shop: SkillShop) => Promise<T>, deps: MarketDeps = {}): Promise<T> {
  if (!REPO.test(link.from)) throw new MarketError("That isn't a repository on GitHub.");
  const dir = await mkdtemp(path.join(tmpdir(), "inspa-skill-"));
  try {
    const url = (deps.address ?? ((from) => `https://github.com/${from}.git`))(link.from);
    try {
      // The names of the files come first, each file when it is read.
      await git(dir, [
        "-c",
        "core.symlinks=false",
        "clone",
        "-q",
        "--depth",
        "1",
        "--filter=blob:none",
        "--no-checkout",
        ...(link.ref ? [`--branch=${link.ref}`] : []),
        "--",
        url,
        ".",
      ]);
    } catch {
      throw new MarketError(`Can't open ${link.from} on GitHub. Check the link, and that you may see it.`);
    }
    const rev = String(await git(dir, ["rev-parse", "HEAD"])).trim();
    // Only plain files: a link could point outside the skill.
    const tree = String(await git(dir, ["ls-tree", "-r", "-z", "HEAD"]))
      .split("\0")
      .flatMap((l) => {
        const m = /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/s.exec(l);
        return m ? [{ id: m[1]!, path: m[2]! }] : [];
      });
    const read = (id: string) => git(dir, ["cat-file", "blob", id]);
    const under = (folder: string) => tree.filter((f) => !folder || f.path.startsWith(`${folder}/`));
    const main = (folder: string) => tree.find((f) => f.path.toLowerCase() === (folder ? `${folder}/skill.md`.toLowerCase() : "skill.md"));
    const folders = tree.filter((f) => /(^|\/)SKILL\.md$/i.test(f.path)).map((f) => f.path.replace(/\/?[^/]+$/, ""));
    const nameOf = (folder: string) => folder.split("/").pop() || link.from.split("/")[1]!;
    return await use({
      rev,
      skills: folders.map((folder) => ({ name: nameOf(folder), from: link.from, path: folder })),
      async text(folder) {
        const file = main(folder);
        if (!file) throw new MarketError("That skill isn't there any more.");
        return String(await read(file.id));
      },
      async files(folder) {
        const list = under(folder);
        if (!main(folder)) throw new MarketError("That skill isn't there any more.");
        if (list.length > MAX_FILES) throw new MarketError(`This skill has ${list.length} files, which is more than Inspa copies.`);
        const out: SkillFile[] = [];
        let size = 0;
        for (const f of list) {
          const data = await read(f.id);
          size += data.length;
          if (size > MAX_BYTES) throw new MarketError("This skill is too big to copy into a project.");
          out.push({ path: folder ? f.path.slice(folder.length + 1) : f.path, data });
        }
        return out;
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

/** Which of the repository's skills a link or a search result means; undefined when it doesn't say. */
export async function pickSkill(shop: SkillShop, link: SkillLink): Promise<string | undefined> {
  if (link.path !== undefined && shop.skills.some((s) => s.path === link.path)) return link.path;
  if (link.name) {
    const byFolder = shop.skills.find((s) => s.name === link.name);
    if (byFolder) return byFolder.path;
    // Its folder may be called something else.
    for (const s of shop.skills.slice(0, 60)) if (parseSkill(await shop.text(s.path), s.name).name === link.name) return s.path;
    throw new MarketError(`${link.from} has no skill called "${link.name}" any more.`);
  }
  return shop.skills.length === 1 ? shop.skills[0]!.path : undefined;
}
