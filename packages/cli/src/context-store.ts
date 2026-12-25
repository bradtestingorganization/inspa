/**
 * Saving context: what the agent should know while it builds. Where it is kept, and how a run reads it, is core's
 * `context-files.ts`; this writes it. Each piece is one file, called what the person called it, and its kind is read
 * back from the name:
 *
 * - `<title>.link.md`: a link's title and address, and a readable excerpt of its page, fetched once
 *   ({@link addLink}). A page that can't be read keeps the address and {@link LINK_UNREAD}.
 * - `<title>.transcript.md` and `<title>.md`: pasted text, or a Word document's.
 * - `<title>.chat.md`: a chat with Inspa, as it was when it was saved.
 * - `<title>.<ext>`: any other file as it is.
 *
 * A link or a chat that is saved again takes the place of the one before; any other name already taken gets a number.
 * Text a person adds is checked with core's credential scan: a hit is refused and nothing is written. Words from a web
 * page or a chat have credentials taken out instead.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import {
  contextDirs,
  contextKind,
  contextNames,
  contextTitle,
  COMMITTED_CONTEXT,
  ensureScratchDir,
  projectOf,
  readHead,
  redactString,
  writeFileAtomicSync,
} from "@inspa/core";
import { type ContextEntrySchema, saidWords } from "@inspa/protocol";
import type { z } from "zod";
import { docxText } from "./docx.js";
import type { PublicChat } from "./thread.js";
import { fetchLinkPage, type LinkFetchOptions } from "./link-fetch.js";

/** Largest file. */
export const MAX_CONTEXT_FILE_BYTES = 10 * 1024 * 1024;
/** Longest text, in characters. */
export const MAX_CONTEXT_TEXT = 2 * 1024 * 1024;
const MAX_NAME = 80;

export type ContextEntry = z.infer<typeof ContextEntrySchema>;
/** Whose it is: the design's own, or the whole project's. */
export type ContextPlace = "design" | "project";

export const LINK_UNREAD = "Couldn't read this page, so your agent gets only its address.";
const SECRET_REFUSAL = "This looks like it contains a password, key or token, so it wasn't saved. Take that out and try again.";

export class ContextError extends Error {
  constructor(
    message: string,
    readonly code: "invalid" | "too-large" | "secret" | "not-found" | "no-design",
  ) {
    super(message);
  }
}

/** A title as a file name every system takes: never empty, never a path. */
export function contextFileName(title: string): string {
  const name = title
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}\p{M} _()&+,'-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME)
    .trim();
  // Windows keeps these for itself.
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) return `${name} file`;
  return name || "Untitled";
}

const baseName = (name: string) => name.replace(/\\/g, "/").split("/").pop()!;
const hasSecret = (text: string) => redactString(text) !== text;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

function freeName(dir: string, title: string, suffix: string): string {
  for (let n = 1; ; n++) {
    const name = `${n === 1 ? title : `${title} ${n}`}${suffix}`;
    if (!existsSync(path.join(dir, name))) return name;
  }
}

/** The file in `dir` ending in `suffix` with `line` near its top. */
function fileWith(dir: string, suffix: string, line: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  return readdirSync(dir)
    .filter((n) => n.endsWith(suffix))
    .find((n) => readHead(path.join(dir, n), 8192).split("\n", 6).includes(line));
}

function checkUrl(given: string): string {
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(given.trim()) ? given.trim() : `https://${given.trim()}`);
  } catch {
    throw new ContextError("That isn't a web address. Copy it from your browser and paste it here.", "invalid");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new ContextError("Only web addresses can be added.", "invalid");
  // Only the query is scanned: a path segment such as a Google Docs id is long and mixed-case but not a secret.
  if (u.username || u.password || hasSecret(u.search)) throw new ContextError(SECRET_REFUSAL, "secret");
  return u.toString();
}

/** Lines say when they were said ("[00:01:12] …", "Ana  0:32"), or the same person speaks again ("Ana: …"). */
export function looksSpoken(text: string): boolean {
  const lines = text.split("\n", 400).map((l) => l.trim());
  if (lines.filter((l) => /^(\p{L}[\p{L}\p{N} .'-]{0,40}\s)?[[(]?\d{1,2}:\d{2}(:\d{2})?\b/u.test(l)).length >= 3) return true;
  const who = lines.flatMap((l) => /^(\p{L}[\p{L}\p{N} .'-]{0,40}):\s/u.exec(l)?.[1] ?? []);
  return who.length >= 3 && new Set(who).size < who.length;
}

/** The context of the folder a daemon works in: its project's, and its design's own when it is one. */
export function createContextStore(root: string) {
  const { project } = projectOf(root);

  async function dirOf(place: ContextPlace): Promise<string> {
    const dirs = await contextDirs(root);
    const dir = dirs[place];
    if (!dir) throw new ContextError("Open a design first, or save it for the whole project.", "no-design");
    return dir;
  }

  const entry = (dir: string, name: string, at: ContextEntry["in"]): ContextEntry => {
    const kind = contextKind(name);
    const head = kind === "link" ? readHead(path.join(dir, name), 8192).split("\n", 6) : [];
    const url = head.map((l) => /^<(https?:\/\/.+)>$/.exec(l)?.[1]).find(Boolean);
    return {
      name,
      kind,
      title: contextTitle(dir, name),
      in: at,
      size: statSync(path.join(dir, name)).size,
      ...(url ? { url } : {}),
      ...(head.includes(LINK_UNREAD) ? { note: LINK_UNREAD } : {}),
    };
  };

  async function write(place: ContextPlace, pick: (dir: string) => string, data: string | Uint8Array): Promise<ContextEntry> {
    const dir = await dirOf(place);
    // `.inspa/` ignores itself in git: nothing here is ever committed.
    await ensureScratchDir(project);
    mkdirSync(dir, { recursive: true });
    const name = pick(dir);
    writeFileAtomicSync(path.join(dir, name), data);
    return entry(dir, name, place);
  }

  /** A piece of context by its name; a name is never a path. */
  async function find(place: ContextEntry["in"], name: string): Promise<{ dir: string; file: string }> {
    const dir = place === "code" ? path.join(path.resolve(root), COMMITTED_CONTEXT) : await dirOf(place);
    if (!(await contextNames(dir)).includes(name)) throw new ContextError("That isn't there any more.", "not-found");
    return { dir, file: path.join(dir, name) };
  }

  async function addText(place: ContextPlace, title: string, text: string): Promise<ContextEntry> {
    if (!text.trim()) throw new ContextError("There is no text to save.", "invalid");
    if (text.length > MAX_CONTEXT_TEXT) throw new ContextError("That text is too long. The most is about 2 million letters.", "too-large");
    if (hasSecret(text) || hasSecret(title)) throw new ContextError(SECRET_REFUSAL, "secret");
    const said = looksSpoken(text);
    const name = contextFileName(title.trim() || (said ? "Call transcript" : oneLine(text.trim().split("\n", 1)[0]!).slice(0, 50)));
    return write(place, (dir) => freeName(dir, name, said ? ".transcript.md" : ".md"), text);
  }

  return {
    /** Where something goes when nobody says: the open design, or the project when none is open. */
    async usual(): Promise<ContextPlace> {
      return (await contextDirs(root)).design ? "design" : "project";
    },

    async list(): Promise<{ entries: ContextEntry[]; design: boolean }> {
      const dirs = await contextDirs(root);
      const all = async (dir: string | undefined, at: ContextEntry["in"]) =>
        dir
          ? (await contextNames(dir))
              .map((name) => ({ name, at: statSync(path.join(dir, name)).mtimeMs }))
              .sort((a, b) => b.at - a.at)
              .map(({ name }) => entry(dir, name, at))
          : [];
      const entries = [
        ...(await all(dirs.design, "design")),
        ...(await all(dirs.project, "project")),
        ...(await all(path.join(path.resolve(root), COMMITTED_CONTEXT), "code")),
      ];
      return { entries, design: !!dirs.design };
    },

    addText,

    /** Its page is read once, now. A refused address is never fetched. */
    async addLink(place: ContextPlace, given: string, opts?: LinkFetchOptions): Promise<ContextEntry> {
      const url = checkUrl(given);
      await dirOf(place);
      const page = await fetchLinkPage(url, opts);
      const { hostname, pathname } = new URL(url);
      const title = (page.ok && oneLine(redactString(page.title))) || `${hostname.replace(/^www\./, "")}${pathname.length > 1 ? pathname : ""}`;
      const said = page.ok ? `Fetched ${page.fetchedAt}.\n\n${redactString(page.text)}` : LINK_UNREAD;
      return write(
        place,
        (dir) => fileWith(dir, ".link.md", `<${url}>`) ?? freeName(dir, contextFileName(title), ".link.md"),
        `# ${title}\n\n<${url}>\n\n${said}\n`,
      );
    },

    async addFile(place: ContextPlace, given: string, bytes: Uint8Array): Promise<ContextEntry> {
      if (!bytes.byteLength) throw new ContextError("That file is empty.", "invalid");
      if (bytes.byteLength > MAX_CONTEXT_FILE_BYTES)
        throw new ContextError(`That file is too big. The most is ${MAX_CONTEXT_FILE_BYTES / 1024 / 1024} MB.`, "too-large");
      const file = baseName(given);
      const ext = /\.[a-z0-9]{1,10}$/i.exec(file)?.[0].toLowerCase() ?? "";
      const title = ext ? file.slice(0, -ext.length) : file;
      const doc = ext === ".docx" ? docxText(bytes) : undefined;
      if (doc) return addText(place, title, doc);
      // Text is checked like pasted text; anything else is kept as it is.
      const text = Buffer.from(bytes).toString("utf8");
      const isText = !text.includes("\u0000") && !text.includes("\uFFFD");
      if (isText && [".md", ".txt", ""].includes(ext)) return addText(place, title, text);
      if (hasSecret(file) || (isText && hasSecret(text))) throw new ContextError(SECRET_REFUSAL, "secret");
      return write(place, (dir) => freeName(dir, contextFileName(title), ext || ".bin"), bytes);
    },

    /** What was said in a chat, so other designs and later chats can build on it. */
    async addChat(place: ContextPlace, chat: PublicChat, design?: string): Promise<ContextEntry> {
      if (!chat.messages.length) throw new ContextError("Nothing was said in that chat yet.", "invalid");
      const said = chat.messages.flatMap((m) => [
        `Designer: ${saidWords(m.prompt)}${m.images?.length ? " [with a picture]" : ""}`,
        ...(m.questions ?? []).flatMap((q) => [`Inspa asked: ${q.text}`, ...(q.answer ? [`Designer: ${q.answer}`] : [])]),
        ...(m.headline || m.summary ? [`Inspa: ${[m.headline, m.summary].filter(Boolean).join(". ")}`] : []),
        ...(m.kept ? [`The designer kept version ${m.kept.toUpperCase()}.`] : []),
      ]);
      const mark = `<!-- chat ${chat.id} of ${chat.session ?? "the project"} -->`;
      const title = oneLine(redactString(chat.title));
      const from = `A chat with Inspa${design ? ` in the design "${oneLine(design)}"` : ""}, last active ${chat.activeAt.slice(0, 10)}.`;
      return write(
        place,
        (dir) => fileWith(dir, ".chat.md", mark) ?? freeName(dir, contextFileName(title), ".chat.md"),
        `# ${title}\n\n${mark}\n\n${from}\n\n${redactString(said.join("\n\n"))}\n`,
      );
    },

    async move(from: ContextPlace, name: string, to: ContextPlace): Promise<ContextEntry> {
      const { dir, file } = await find(from, name);
      const dest = await dirOf(to);
      if (dest === dir) return entry(dir, name, from);
      mkdirSync(dest, { recursive: true });
      const suffix = /(\.(link|chat|transcript)\.md|\.[a-z0-9]{1,10})$/i.exec(name)?.[0] ?? "";
      const now = freeName(dest, name.slice(0, name.length - suffix.length), suffix);
      renameSync(file, path.join(dest, now));
      return entry(dest, now, to);
    },

    async remove(place: ContextPlace, name: string): Promise<void> {
      rmSync((await find(place, name)).file);
    },

    async read(place: ContextEntry["in"], name: string): Promise<Buffer> {
      return readFileSync((await find(place, name)).file);
    },
  };
}
