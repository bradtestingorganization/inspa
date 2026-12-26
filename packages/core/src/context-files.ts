/**
 * Context: what the agent should know while it builds (call transcripts, references, briefs, links, earlier chats).
 * It is kept on this computer, beside the project's other Inspa files, which git ignores:
 *
 *   .inspa/context/<file>                      the whole project's: every design's runs read it
 *   .inspa/sessions/<session>/context/<file>   one design's own, beside its chats; it goes when the design is deleted
 *
 * Both are under the main project folder, whatever folder a design's code is worked on in. Files a team committed in
 * `inspa/context/` are the project's too, and only read.
 *
 * An agent may only read inside the folder it works in, and a design, an option or an agent in the background each work
 * in a git worktree of their own. So {@link contextForRun} copies the context there first, as `.inspa/context/<file>`
 * and `.inspa/context/this-design/<file>`, and answers those paths.
 *
 * No agent can watch a video, so one is kept with a picture of its moments beside it ({@link STILLS}), made when it was
 * added. That is what a run gets in its place; a video without it, and a recording, are for the person alone.
 */
import { closeSync, openSync, readSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import type { ContextFile } from "@inspa/agents";
import { DESIGN_DIR } from "./design-workspace.js";
import { ensureScratchDir, SCRATCH_DIR } from "./scratch.js";

/** Moved to `@inspa/agents` (#200) with the edit prompt, which builds on it. */
export { describeContextFiles } from "@inspa/agents";
export type { ContextFile, ContextKind } from "@inspa/agents";

/** Most files a run's prompt names, the design's own first. */
export const MAX_CONTEXT_IN_PROMPT = 30;
/** How much of a text the prompt quotes, so the agent can tell whether to read it. */
const START_CHARS = 160;

/** Where one design's own context is in the agent's folder. */
const OWN = "this-design";

/** Context a team committed with the project. */
export const COMMITTED_CONTEXT = `${DESIGN_DIR}/context`;

export const projectContextDir = (project: string): string => path.join(path.resolve(project), SCRATCH_DIR, "context");
export const designContextDir = (project: string, session: string): string => path.join(path.resolve(project), SCRATCH_DIR, "sessions", session, "context");

/** What the name of a video's stills adds to the video's own. Never listed as a piece of its own. */
export const STILLS = ".frames.jpg";
export const VIDEO_FILE = /\.(mp4|m4v|mov|webm)$/i;
export const AUDIO_FILE = /\.(mp3|m4a|wav|ogg|aac|flac)$/i;

const WORKTREES = `${path.sep}${SCRATCH_DIR}${path.sep}worktrees${path.sep}`;

/**
 * The project a folder Inspa works in belongs to, and the design's own folder when it is one, or a copy of one. Every
 * such folder is a worktree under the `.inspa/worktrees/` of the project, or of the design it was copied from.
 */
export function projectOf(root: string): { project: string; designRoot?: string } {
  const abs = path.resolve(root);
  const at = abs.indexOf(WORKTREES);
  if (at < 0) return { project: abs };
  const project = abs.slice(0, at);
  const from = at + WORKTREES.length;
  if (!abs.startsWith(`designs${path.sep}`, from)) return { project };
  const copy = abs.indexOf(WORKTREES, from);
  return { project, designRoot: copy < 0 ? abs : abs.slice(0, copy) };
}

/** The design whose folder this is; its worktree holds one session. */
export async function designSessionOf(designRoot: string): Promise<string | undefined> {
  const names = await readdir(path.join(designRoot, SCRATCH_DIR, "sessions")).catch(() => []);
  return names
    .filter((n) => n.endsWith(".json"))
    .map((n) => n.slice(0, -".json".length))
    .sort()[0];
}

/** The context folders of a folder Inspa works in. */
export async function contextDirs(root: string): Promise<{ project: string; design?: string }> {
  const { project, designRoot } = projectOf(root);
  const session = designRoot && (await designSessionOf(designRoot));
  return { project: projectContextDir(project), ...(session ? { design: designContextDir(project, session) } : {}) };
}

/** A design made as a copy of another takes its context along. */
export async function copyDesignContext(project: string, from: string, to: string): Promise<void> {
  await cp(designContextDir(project, from), designContextDir(project, to), { recursive: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
  });
}

/** The kind is read back from the name. */
export function contextKind(file: string): ContextFile["kind"] {
  if (file.endsWith(".link.md")) return "link";
  if (file.endsWith(".chat.md")) return "chat";
  if (/\.(transcript\.md|vtt|srt)$/i.test(file)) return "transcript";
  if (/\.(md|txt)$/i.test(file)) return "doc";
  if (/\.(png|jpe?g|webp|gif|avif)$/i.test(file)) return "picture";
  if (VIDEO_FILE.test(file)) return "video";
  if (AUDIO_FILE.test(file)) return "audio";
  return "file";
}

/** The first `max` bytes of a file as text; empty when it can't be read. */
export function readHead(file: string, max: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(max);
    // A character cut by the bound decodes as U+FFFD at the very end.
    return buf
      .subarray(0, readSync(fd, buf, 0, max, 0))
      .toString("utf8")
      .replace(/\uFFFD+$/, "");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** What a piece of context is called: a link's or a chat's own title, else its file's name. */
export function contextTitle(dir: string, name: string): string {
  const kind = contextKind(name);
  if (kind === "link" || kind === "chat") {
    const first = readHead(path.join(dir, name), 1024).split("\n", 1)[0]!;
    if (first.startsWith("# ")) return first.slice(2).trim();
  }
  return name.replace(/\.(link|chat|transcript)\.md$|\.[a-z0-9]{1,10}$/i, "") || name;
}

async function filesIn(dir: string): Promise<string[]> {
  const all = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return all
    .filter((e) => e.isFile() && !e.name.startsWith(".") && !e.name.endsWith(".tmp"))
    .map((e) => e.name)
    .sort();
}

/** The names in a context folder, sorted. A missing folder has none. */
export async function contextNames(dir: string): Promise<string[]> {
  const names = await filesIn(dir);
  return names.filter((n) => !n.endsWith(STILLS) || !names.includes(n.slice(0, -STILLS.length)));
}

/** The files of a context folder an agent can read, each with the name of the piece it stands for. */
async function readable(dir: string): Promise<Array<{ file: string; name: string }>> {
  const files = await filesIn(dir);
  return (await contextNames(dir)).flatMap((name) => {
    const kind = contextKind(name);
    if (kind === "audio") return [];
    if (kind !== "video") return [{ file: name, name }];
    return files.includes(name + STILLS) ? [{ file: name + STILLS, name }] : [];
  });
}

/** Make `to` hold what `from` holds. A file that is the same already is left. */
async function mirror(from: string, names: readonly string[], to: string): Promise<void> {
  if (names.length) await mkdir(to, { recursive: true });
  for (const old of await filesIn(to)) if (!names.includes(old)) await rm(path.join(to, old), { force: true });
  for (const name of names) {
    const [now, was] = await Promise.all([stat(path.join(from, name)), stat(path.join(to, name)).catch(() => undefined)]);
    // Whole seconds: not every disk keeps more.
    if (was?.size === now.size && Math.floor(was.mtimeMs / 1000) === Math.floor(now.mtimeMs / 1000)) continue;
    await copyFile(path.join(from, name), path.join(to, name));
    await utimes(path.join(to, name), now.atime, now.mtime);
  }
}

/** The context a run in `root` may read, by its path there: the design's own, then the project's. */
export async function contextForRun(root: string): Promise<ContextFile[]> {
  const abs = path.resolve(root);
  const dirs = await contextDirs(abs);
  const here = projectContextDir(abs);
  const own = dirs.design ? await readable(dirs.design) : [];
  const shared = await readable(dirs.project);
  const files = (pieces: typeof own) => pieces.map((p) => p.file);
  if (here !== dirs.project) {
    if (own.length || shared.length) await ensureScratchDir(abs);
    await mirror(dirs.project, files(shared), here);
    if (dirs.design) await mirror(dirs.design, files(own), path.join(here, OWN));
  }
  const committed = path.join(abs, COMMITTED_CONTEXT);
  const piece =
    (dir: string, at: string) =>
    ({ file: real, name }: (typeof own)[number]) => {
      const kind = contextKind(name);
      const start =
        kind === "doc" || kind === "transcript"
          ? readHead(path.join(dir, name), START_CHARS * 4)
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, START_CHARS)
          : "";
      return { path: `${at}/${real}`, kind, title: contextTitle(dir, name), ...(start ? { start } : {}) };
    };
  return [
    ...own.map(piece(path.join(here, OWN), `${SCRATCH_DIR}/context/${OWN}`)),
    ...shared.map(piece(here, `${SCRATCH_DIR}/context`)),
    ...(await readable(committed)).map(piece(committed, COMMITTED_CONTEXT)),
  ].slice(0, MAX_CONTEXT_IN_PROMPT);
}
