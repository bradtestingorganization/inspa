/**
 * Home folders (#595, master doc › C02 Home, Terms › Folder): a person's own grouping of designs and drafts on Home.
 *
 * Folders are per-computer Home metadata, `<configDir>/home-folders.json` beside the launcher's `recents.json`, never
 * in any repo. Filing or moving an item never touches code or git state. One folder per item; an item filed nowhere
 * is Unfiled. A folder holds no context (Decisions › Context: "context belongs to a project or a draft, never to a
 * folder"): the record has no such field and {@link attachContextToFolder} always refuses.
 *
 * An item is a design (`{ kind: "design", project, design }`: the project folder and the design's session name) or a
 * draft (`{ kind: "draft", project, draft }`: the folder holding the draft and the draft's name). The file is written atomically (temp file, then rename) with mode
 * 0600 in a 0700 folder. A file that is not a folders file is moved aside to `home-folders.json.corrupt-<time>` and
 * the list starts empty.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configDir, type Env } from "./cloud-auth.js";

/** `project` is the folder that holds the design or the draft (draft names are per project: two projects can each have `sketch`). */
export type HomeItem = { kind: "design"; project: string; design: string } | { kind: "draft"; project: string; draft: string };

export interface HomeFolder {
  id: string;
  name: string;
  createdAt: string;
}

export interface FiledItem {
  item: HomeItem;
  folder: string;
}

export interface HomeFolders {
  folders: HomeFolder[];
  filed: FiledItem[];
}

export interface ListedFolder extends HomeFolder {
  count: number;
}

export interface FolderListing {
  folders: ListedFolder[];
  /** Items filed into each folder, by folder id. */
  items: Record<string, HomeItem[]>;
  /** The known items (when given) that are in no folder. */
  unfiled: HomeItem[];
}

/** Plain-sentence refusals; `code` maps to an HTTP status in the routes. */
export class HomeFolderError extends Error {
  constructor(
    message: string,
    readonly code: "not-found" | "invalid" | "context-on-folder",
  ) {
    super(message);
  }
}

export const MAX_FOLDERS = 200;
export const MAX_FOLDER_NAME = 80;
export const MAX_FILED = 5000;
const MAX_FIELD = 4096;

export const homeFoldersPath = (env: Env = process.env) => path.join(configDir(env), "home-folders.json");

const text = (v: unknown, max = MAX_FIELD): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** One item with only its own fields, or null when it is not one. */
export function homeItemOf(v: unknown): HomeItem | null {
  const i = v as Record<string, unknown> | null;
  if (!i || typeof i !== "object") return null;
  if (i.kind === "design" && text(i.project) && text(i.design)) return { kind: "design", project: i.project, design: i.design };
  if (i.kind === "draft" && text(i.project) && text(i.draft)) return { kind: "draft", project: i.project, draft: i.draft };
  return null;
}

/** The identity of an item: two spellings of the same design or draft are one entry. */
export function homeItemKey(item: HomeItem): string {
  return `${item.kind}:${path.resolve(item.project)}:${item.kind === "design" ? item.design : item.draft}`;
}

function folderOf(v: unknown): HomeFolder | null {
  const f = v as Record<string, unknown> | null;
  if (!f || typeof f !== "object") return null;
  if (!text(f.id, 64) || !text(f.name, MAX_FOLDER_NAME) || !text(f.createdAt, 64)) return null;
  return { id: f.id, name: f.name, createdAt: f.createdAt };
}

const empty = (): HomeFolders => ({ folders: [], filed: [] });

export function readHomeFolders(file: string): HomeFolders {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return empty();
    throw e;
  }
  try {
    const data = JSON.parse(raw) as { folders?: unknown; filed?: unknown } | null;
    if (!data || !Array.isArray(data.folders) || !Array.isArray(data.filed)) throw new Error("not a folders file");
    const folders = data.folders.map(folderOf);
    if (folders.some((f) => f === null)) throw new Error("not a folders file");
    const ids = new Set((folders as HomeFolder[]).map((f) => f.id));
    const filed: FiledItem[] = [];
    for (const e of data.filed as unknown[]) {
      const r = e as { item?: unknown; folder?: unknown } | null;
      const item = homeItemOf(r?.item);
      if (!item || typeof r?.folder !== "string") throw new Error("not a folders file");
      // An entry for a folder that is gone is Unfiled; not a reason to throw the file away.
      if (ids.has(r.folder)) filed.push({ item, folder: r.folder });
    }
    return { folders: folders as HomeFolder[], filed };
  } catch {
    try {
      renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {
      /* could not move it; the next write replaces it */
    }
    return empty();
  }
}

function writeHomeFolders(file: string, data: HomeFolders): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ version: 1, ...data }, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function cleanName(name: unknown): string {
  const n = typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "";
  if (!n) throw new HomeFolderError("A folder needs a name.", "invalid");
  if (n.length > MAX_FOLDER_NAME) throw new HomeFolderError(`A folder name can be at most ${MAX_FOLDER_NAME} characters.`, "invalid");
  return n;
}

function find(data: HomeFolders, id: string): HomeFolder {
  const f = data.folders.find((x) => x.id === id);
  if (!f) throw new HomeFolderError("That folder isn't there any more.", "not-found");
  return f;
}

export function createFolder(file: string, name: unknown, now = new Date()): HomeFolder {
  const data = readHomeFolders(file);
  if (data.folders.length >= MAX_FOLDERS) throw new HomeFolderError(`Home can hold at most ${MAX_FOLDERS} folders.`, "invalid");
  const folder: HomeFolder = { id: randomUUID(), name: cleanName(name), createdAt: now.toISOString() };
  writeHomeFolders(file, { ...data, folders: [...data.folders, folder] });
  return folder;
}

export function renameFolder(file: string, id: string, name: unknown): HomeFolder {
  const data = readHomeFolders(file);
  const folder = { ...find(data, id), name: cleanName(name) };
  writeHomeFolders(file, { ...data, folders: data.folders.map((f) => (f.id === id ? folder : f)) });
  return folder;
}

/** Deletes the folder; its items go back to Unfiled. The designs and drafts themselves are not touched. */
export function deleteFolder(file: string, id: string): void {
  const data = readHomeFolders(file);
  find(data, id);
  writeHomeFolders(file, { folders: data.folders.filter((f) => f.id !== id), filed: data.filed.filter((e) => e.folder !== id) });
}

/**
 * Files an item into a folder (moving it out of any other), or back to Unfiled with `folder: null`. Only this file
 * changes: never the item's code or git state.
 */
export function fileItem(file: string, item: HomeItem, folder: string | null): void {
  const data = readHomeFolders(file);
  if (folder !== null) find(data, folder);
  const key = homeItemKey(item);
  const filed = data.filed.filter((e) => homeItemKey(e.item) !== key);
  if (folder !== null) {
    if (filed.length >= MAX_FILED) throw new HomeFolderError(`Home folders can hold at most ${MAX_FILED} items.`, "invalid");
    filed.push({ item, folder });
  }
  writeHomeFolders(file, { ...data, filed });
}

/** The folders with their counts and items, and which of `known` (everything Home shows) is Unfiled. */
export function listFolders(file: string, known: HomeItem[] = []): FolderListing {
  const data = readHomeFolders(file);
  const items: Record<string, HomeItem[]> = Object.fromEntries(data.folders.map((f) => [f.id, [] as HomeItem[]]));
  for (const e of data.filed) items[e.folder]?.push(e.item);
  const filedKeys = new Set(data.filed.map((e) => homeItemKey(e.item)));
  return {
    folders: data.folders.map((f) => ({ ...f, count: items[f.id]?.length ?? 0 })),
    items,
    unfiled: known.filter((i) => !filedKeys.has(homeItemKey(i))),
  };
}

/** Always refuses: context belongs to a project or a draft, never to a folder (Decisions › Context). */
export function attachContextToFolder(): never {
  throw new HomeFolderError("Context belongs to a project or a draft, never to a folder. Add it to a project or a draft instead.", "context-on-folder");
}
