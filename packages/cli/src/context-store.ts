/**
 * Context storage (#595, master doc › Decisions › Context, Terms › Context, C02 Home "Add context"): the briefs,
 * links, meeting transcripts, docs and files an agent run should know.
 *
 * - A project's context is `inspa/context/` in the project ({@link projectContextDir}).
 * - A draft keeps its own context with the draft (#1182, Terms › Draft): a draft is its own folder under the projects
 *   folder (`~/Inspa/<name>`, `projectsRoot()`) with no repo, so its context is `<draft folder>/inspa/context/`
 *   ({@link draftContextDir}). When Make it real links the draft to a repo, {@link moveDraftContextToProject} moves it
 *   into that project's `inspa/context/` and it is gone from the draft (#722).
 * - Folders never hold context (`home-folders.ts`).
 *
 * How each kind is stored, by name (the kind is read back from the name):
 * - `link`: `<slug>.link.md`, a small Markdown file with the title and the URL. Added from Home it is fetched once
 *   ({@link addLinkContextIn}, #1216): the page's title, when it was fetched and a readable excerpt (credentials
 *   redacted) go below the URL; a page that can't be read keeps the URL and {@link LINK_UNREAD}. Re-adding the same URL
 *   replaces that file.
 * - `transcript`: `<slug>.transcript.md`, the text.
 * - `doc`: `<slug>.md`, the text.
 * - `file`: `<slug>.<ext>`, the uploaded bytes as they are, at most {@link MAX_CONTEXT_FILE_BYTES}.
 *
 * Names are slugged (lower case, `a-z0-9-`), so nothing can escape the context folder; a name already taken gets
 * `-2`, `-3`. Text is checked with core's credential scan ({@link redactString}): a hit is refused with a plain
 * sentence and nothing is written.
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DESIGN_DIR, redactString } from "@inspa/core";
import { fetchLinkPage, type LinkFetchOptions, type LinkPage } from "./link-fetch.js";

export const CONTEXT_DIR = "context";
export const CONTEXT_PATH = `${DESIGN_DIR}/${CONTEXT_DIR}`;
export const CONTEXT_KINDS = ["file", "link", "transcript", "doc"] as const;
export type ContextKind = (typeof CONTEXT_KINDS)[number];

/** Largest uploaded file. */
export const MAX_CONTEXT_FILE_BYTES = 10 * 1024 * 1024;
/** Largest pasted transcript or doc, in characters. */
export const MAX_CONTEXT_TEXT = 2 * 1024 * 1024;
const MAX_SLUG = 60;

export type ContextInput =
  | { kind: "link"; name: string; url: string; page?: LinkPage }
  | { kind: "transcript" | "doc"; name: string; content: string }
  | { kind: "file"; name: string; content: Uint8Array };

export interface ContextEntry {
  /** The file's name inside the context folder. */
  name: string;
  kind: ContextKind;
  /** What Home and a run show: the link's title, or the name without its suffix. */
  title: string;
  size: number;
  /** A link whose page couldn't be read: the one plain sentence Home shows ({@link LINK_UNREAD}). */
  note?: string;
}

/** What Home's listing carries of one piece of context (#1242): an entry, with a transcript's or doc's excerpt. */
export interface HomeContextEntry extends ContextEntry {
  /** The first {@link CONTEXT_EXCERPT_BYTES} of a transcript's or doc's text; never for a file or a link. */
  excerpt?: string;
}

/** How much of a transcript or doc Home reads for search. */
export const CONTEXT_EXCERPT_BYTES = 2048;
/** How many pieces of context per project or draft carry an excerpt to Home. */
export const MAX_HOME_CONTEXT = 50;

/** What Home's row and the `.link.md` say when a link's page couldn't be read (DX-5 State). */
export const LINK_UNREAD = "Couldn't read this page; the agent gets the link only.";

export interface RunContextEntry extends ContextEntry {
  /** Relative to the project root, POSIX (`inspa/context/brief.md`). */
  path: string;
  /** Where it comes from. */
  from: "project" | "draft";
}

export class ContextError extends Error {
  constructor(
    message: string,
    readonly code: "invalid" | "too-large" | "secret" | "not-found",
  ) {
    super(message);
  }
}

export const projectContextDir = (root: string) => path.join(path.resolve(root), DESIGN_DIR, CONTEXT_DIR);
/**
 * A draft's own context: `<draft folder>/inspa/context/`, where `draftsRoot` is the folder that holds the drafts (the
 * projects folder, `projectsRoot()`) and `draft` the draft's folder name. Callers take `draft` from the drafts listing
 * (`drafts-home.ts` `findDraft`), so it is never a path.
 */
export const draftContextDir = (draftsRoot: string, draft: string) => projectContextDir(path.join(path.resolve(draftsRoot), draft));

/** `Q3 Brief (final).pdf` → `q3-brief-final`. Never empty, never a path. */
export function contextSlug(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, "");
  return s || "context";
}

/** The uploaded file's extension, safe: `.pdf`, `.png`; none when it has no plain one. */
function fileExt(name: string): string {
  const ext = path.extname(path.basename(name.replace(/\\/g, "/"))).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : "";
}

function stem(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/"));
  const ext = path.extname(base);
  return ext ? base.slice(0, -ext.length) : base;
}

export function kindOf(file: string): ContextKind {
  if (file.endsWith(".link.md")) return "link";
  if (file.endsWith(".transcript.md")) return "transcript";
  if (file.endsWith(".md")) return "doc";
  return "file";
}

function hasSecret(text: string): boolean {
  return redactString(text) !== text;
}

const SECRET_REFUSAL = "This looks like it contains a password, key or token, so it wasn't saved. Remove it and try again.";

function freeName(dir: string, slug: string, suffix: string): string {
  for (let n = 1; ; n++) {
    const name = `${n === 1 ? slug : `${slug}-${n}`}${suffix}`;
    if (!existsSync(path.join(dir, name))) return name;
  }
}

function writeInto(dir: string, name: string, data: string | Uint8Array): void {
  const file = path.join(dir, name);
  // Belt and braces: the slug cannot hold a separator, but the target must still be inside the folder.
  if (path.dirname(file) !== dir) throw new ContextError("That name can't be used.", "invalid");
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function linkFile(title: string, url: string, page?: LinkPage): string {
  const head = `# ${title.replace(/[\r\n]+/g, " ").trim()}\n\n<${url}>\n`;
  if (!page) return head;
  if (!page.ok) return `${head}\n${LINK_UNREAD}\n`;
  // The excerpt is the page's words, not the designer's: credentials in it are redacted, never refused.
  return `${head}\nFetched ${page.fetchedAt}.\n\n${redactString(page.text)}\n`;
}

/** The `.link.md` in `dir` that already holds `url` (re-adding a link refreshes it). */
function linkFileFor(dir: string, url: string): string | undefined {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((n) => n.endsWith(".link.md"))
      .sort();
  } catch {
    return undefined;
  }
  const line = `<${url}>`;
  return names.find((n) => {
    try {
      return readFileSync(path.join(dir, n), "utf8").split("\n", 4).includes(line);
    } catch {
      return false;
    }
  });
}

function checkUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ContextError("That isn't a link inspa can open. Paste a full web address.", "invalid");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new ContextError("Only web links (http or https) can be added.", "invalid");
  if (u.username || u.password) throw new ContextError(SECRET_REFUSAL, "secret");
  return u.toString();
}

/** Adds one piece of context to a context folder; answers its entry. */
export function addContextIn(dir: string, input: ContextInput): ContextEntry {
  const abs = path.resolve(dir);
  const title = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (!title) throw new ContextError("Context needs a name.", "invalid");
  if (input.kind === "link") {
    const url = checkUrl(input.url);
    // Only the query is scanned: a path segment such as a Google Docs id is long and mixed-case but not a secret.
    if (hasSecret(new URL(url).search) || hasSecret(title)) throw new ContextError(SECRET_REFUSAL, "secret");
    const page = input.page;
    // A fetched page's own title wins; the designer's name stays the file's name.
    const shown = page?.ok && page.title ? redactString(page.title).replace(/\s+/g, " ").trim() || title : title;
    const name = linkFileFor(abs, url) ?? freeName(abs, contextSlug(title), ".link.md");
    const body = linkFile(shown, url, page);
    writeInto(abs, name, body);
    return { name, kind: "link", title: shown, size: Buffer.byteLength(body), ...(page && !page.ok ? { note: LINK_UNREAD } : {}) };
  }
  if (input.kind === "transcript" || input.kind === "doc") {
    if (typeof input.content !== "string") throw new ContextError("Context text is missing.", "invalid");
    if (input.content.length > MAX_CONTEXT_TEXT) throw new ContextError("That text is too long to add as context.", "too-large");
    if (hasSecret(input.content) || hasSecret(title)) throw new ContextError(SECRET_REFUSAL, "secret");
    const name = freeName(abs, contextSlug(stem(title)), input.kind === "transcript" ? ".transcript.md" : ".md");
    writeInto(abs, name, input.content);
    return { name, kind: input.kind, title: stem(title), size: Buffer.byteLength(input.content) };
  }
  if (input.kind === "file") {
    const bytes = input.content;
    if (!(bytes instanceof Uint8Array)) throw new ContextError("The file is missing.", "invalid");
    if (bytes.byteLength > MAX_CONTEXT_FILE_BYTES) {
      throw new ContextError(`That file is too big to add as context (the most is ${MAX_CONTEXT_FILE_BYTES / 1024 / 1024} MB).`, "too-large");
    }
    if (hasSecret(title)) throw new ContextError(SECRET_REFUSAL, "secret");
    const ext = fileExt(title);
    // Text uploads are scanned like pasted text; binary ones (no NUL-free UTF-8) are kept as they are.
    const asText = Buffer.from(bytes).toString("utf8");
    if (!asText.includes("\u0000") && !asText.includes("�") && hasSecret(asText)) throw new ContextError(SECRET_REFUSAL, "secret");
    // A `.md` upload is a doc; keep every other extension, and never let one read as a link or transcript.
    const name = freeName(abs, contextSlug(stem(title)), ext || ".bin");
    writeInto(abs, name, bytes);
    return { name, kind: kindOf(name), title: stem(title), size: bytes.byteLength };
  }
  throw new ContextError("Context is a file, a link, a transcript or a doc.", "invalid");
}

/**
 * Adds a link and fetches its page once (#1216): checked like {@link addContextIn} first, so a refused link is never
 * fetched; then the excerpt (or {@link LINK_UNREAD}) is written with it.
 */
export async function addLinkContextIn(dir: string, input: { name: string; url: string }, opts?: LinkFetchOptions): Promise<ContextEntry> {
  const title = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (!title) throw new ContextError("Context needs a name.", "invalid");
  const url = checkUrl(input.url);
  if (hasSecret(new URL(url).search) || hasSecret(title)) throw new ContextError(SECRET_REFUSAL, "secret");
  const page = await fetchLinkPage(url, opts);
  return addContextIn(dir, { kind: "link", name: title, url, page });
}

function titleOf(dir: string, name: string, kind: ContextKind): string {
  if (kind === "link") {
    try {
      const first = readFileSync(path.join(dir, name), "utf8").split("\n", 1)[0] ?? "";
      if (first.startsWith("# ")) return first.slice(2).trim();
    } catch {
      /* fall through to the name */
    }
    return name.slice(0, -".link.md".length);
  }
  if (kind === "transcript") return name.slice(0, -".transcript.md".length);
  return stem(name);
}

function unread(dir: string, name: string): boolean {
  try {
    return readFileSync(path.join(dir, name), "utf8").split("\n", 6).includes(LINK_UNREAD);
  } catch {
    return false;
  }
}

/** The context in one folder, by name. A missing folder is no context. */
export function listContextIn(dir: string): ContextEntry[] {
  const abs = path.resolve(dir);
  let names: string[];
  try {
    names = readdirSync(abs);
  } catch {
    return [];
  }
  return names
    .filter((n) => !n.startsWith(".") && !n.endsWith(".tmp"))
    .filter((n) => {
      try {
        return statSync(path.join(abs, n)).isFile();
      } catch {
        return false;
      }
    })
    .sort()
    .map((name) => {
      const kind = kindOf(name);
      const entry: ContextEntry = { name, kind, title: titleOf(abs, name, kind), size: statSync(path.join(abs, name)).size };
      if (kind === "link" && unread(abs, name)) entry.note = LINK_UNREAD;
      return entry;
    });
}

/** Reads the start of `file` into `buf`; answers how many bytes (0 for a file that can't be read). */
function readHead(file: string, buf: Buffer): number {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    return readSync(fd, buf, 0, buf.length, 0);
  } catch {
    return 0;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The first {@link CONTEXT_EXCERPT_BYTES} of a text file as plain text: whitespace folded, a cut character at the end
 * dropped. Reads only that much of the file.
 */
export function contextExcerpt(file: string): string {
  const buf = Buffer.alloc(CONTEXT_EXCERPT_BYTES);
  const n = readHead(file, buf);
  let text = buf.subarray(0, n).toString("utf8");
  // A multi-byte character cut by the bound decodes as U+FFFD at the very end: drop it.
  if (n === CONTEXT_EXCERPT_BYTES) text = text.replace(/\uFFFD+$/, "");
  return text.replace(/\s+/g, " ").trim().slice(0, CONTEXT_EXCERPT_BYTES);
}

/**
 * Context for Home's listing and search (#1242): the folder's entries (all of them, so counts stay true), the first
 * {@link MAX_HOME_CONTEXT} by name with a transcript's or doc's excerpt. An uploaded file (even a `.txt`) or a link
 * gives its name only: Home never gets a file body.
 */
export function listContextForHome(dir: string, entries: ContextEntry[] = listContextIn(dir)): HomeContextEntry[] {
  const abs = path.resolve(dir);
  return entries.map((e, i) =>
    i < MAX_HOME_CONTEXT && (e.kind === "transcript" || e.kind === "doc") ? { ...e, excerpt: contextExcerpt(path.join(abs, e.name)) } : e,
  );
}

/** Removes one piece of context by its name in the folder. */
export function removeContextIn(dir: string, name: string): void {
  const abs = path.resolve(dir);
  const file = path.join(abs, name);
  if (typeof name !== "string" || !name || path.dirname(file) !== abs || name.startsWith(".")) {
    throw new ContextError("That context isn't there.", "not-found");
  }
  if (!existsSync(file) || !statSync(file).isFile()) throw new ContextError("That context isn't there.", "not-found");
  rmSync(file);
}

export const addContext = (root: string, input: ContextInput) => addContextIn(projectContextDir(root), input);
export const listContext = (root: string) => listContextIn(projectContextDir(root));
export const removeContext = (root: string, name: string) => removeContextIn(projectContextDir(root), name);

export const addDraftContext = (root: string, draft: string, input: ContextInput) => addContextIn(draftContextDir(root, draft), input);
export const listDraftContext = (root: string, draft: string) => listContextIn(draftContextDir(root, draft));
export const removeDraftContext = (root: string, draft: string, name: string) => removeContextIn(draftContextDir(root, draft), name);

/**
 * Make it real (#595 AC 3, #722): the draft's context (`from` is the folder that holds the drafts) moves into
 * `toRoot`'s `inspa/context/`. A name already taken there gets `-2`. Answers the moved entries, by their new names.
 */
export function moveDraftContextToProject(from: string, draft: string, toRoot: string): ContextEntry[] {
  const src = draftContextDir(from, draft);
  const dest = projectContextDir(toRoot);
  const moved: ContextEntry[] = [];
  for (const e of listContextIn(src)) {
    const ext = e.kind === "link" ? ".link.md" : e.kind === "transcript" ? ".transcript.md" : path.extname(e.name);
    const base = e.name.slice(0, e.name.length - ext.length);
    const name = freeName(dest, base, ext);
    mkdirSync(dest, { recursive: true });
    const data = readFileSync(path.join(src, e.name));
    writeInto(dest, name, data);
    rmSync(path.join(src, e.name));
    moved.push({ ...e, name });
  }
  rmSync(src, { recursive: true, force: true });
  return moved;
}

/**
 * What a run reads (#595, for engine's prompt wiring on #314): the project's context, plus the draft's own when a
 * draft is given. Paths are relative to `root`, so a run can list the context it used.
 */
export function contextForRun(root: string, draft?: string): RunContextEntry[] {
  const project = listContext(root).map((e) => ({ ...e, path: `${CONTEXT_PATH}/${e.name}`, from: "project" as const }));
  if (!draft) return project;
  const rel = path.relative(path.resolve(root), draftContextDir(root, draft)).split(path.sep).join("/");
  const own = listDraftContext(root, draft).map((e) => ({ ...e, path: `${rel}/${e.name}`, from: "draft" as const }));
  return [...project, ...own];
}

/** Context count for a project, as Home shows "Context · N". */
export const contextCount = (root: string) => listContext(root).length;
