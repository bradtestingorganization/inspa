/**
 * Reading a Figma frame with the person's own token: its layers, how it looks, its pictures and its icons. Only GETs, and
 * the token goes to Figma's API alone. What was read is kept beside the person's settings, never in a project, and a run
 * puts what it needs in the app (`./bring.ts`).
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { MAX_EDIT_IMAGE_BYTES } from "@inspa/agents";
import { parseFigmaLink, type FigmaDesign } from "@inspa/protocol";
import { slugifyAssetName, svgProblem } from "../assets.js";
import { writeFileAtomic } from "../atomic-write.js";
import { sniffScratchImage } from "../scratch-images.js";
import { userConfigDir } from "../user-settings.js";
import { figmaOutline, isDrawing, kidsOf, pictureOf, type FigmaEntry, type FigmaNode } from "./outline.js";

const API = "https://api.figma.com";
const TIMEOUT_MS = 60_000;
/** A design read this long ago is forgotten: its message went long since. */
const KEEP_MS = 30 * 24 * 3600_000;
const MAX_PICTURES = 20;
const MAX_DRAWINGS = 40;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_LAYERS_BYTES = 40 * 1024 * 1024;
/** The longest side of the picture of the whole frame, in px. */
const MAX_SIDE = 2400;

/** Reading didn't work; the message says what to do, for the person. `connect`: a token is what it takes. */
export class FigmaError extends Error {
  constructor(
    message: string,
    readonly connect = false,
  ) {
    super(message);
    this.name = "FigmaError";
  }
}

export interface FigmaOptions {
  configDir?: string;
  fetch?: typeof fetch;
}
const dirOf = (o: FigmaOptions) => o.configDir ?? userConfigDir();

/** Where the token is kept: the person's alone (0600), and no agent may read it (agent/index.ts). */
export const figmaTokenFile = (o: FigmaOptions = {}): string => path.join(dirOf(o), "figma.json");

function readToken(o: FigmaOptions): string {
  try {
    const { token } = JSON.parse(readFileSync(figmaTokenFile(o), "utf8")) as { token?: unknown };
    return typeof token === "string" ? token : "";
  } catch {
    return "";
  }
}
export const figmaConnected = (o: FigmaOptions = {}): boolean => readToken(o) !== "";
export const forgetFigmaToken = (o: FigmaOptions = {}): Promise<void> => rm(figmaTokenFile(o), { force: true });

/** Keep the token, once Figma says it is one. */
export async function saveFigmaToken(token: string, o: FigmaOptions = {}): Promise<void> {
  if (!/^[\x21-\x7e]{8,400}$/.test(token)) throw new FigmaError("That isn't a Figma token. Copy the whole token and paste it again.", true);
  const res = await ask("/v1/me", token, o);
  // A token that may only read files is refused here for that alone, and is the right one.
  if (!res.ok && !(res.status === 403 && /scope/i.test(await why(res)))) await refuse(res);
  await mkdir(dirOf(o), { recursive: true, mode: 0o700 });
  await writeFileAtomic(figmaTokenFile(o), `${JSON.stringify({ token })}\n`, "utf8", 0o600);
}

/** The browser tests' stand-in for Figma, on this computer only. */
const standIn = () => {
  const at = process.env.INSPA_FIGMA_API;
  return at && /^http:\/\/127\.0\.0\.1:\d+$/.test(at) ? at : undefined;
};

async function get(url: string, headers: Record<string, string>, o: FigmaOptions): Promise<Response> {
  try {
    return await (o.fetch ?? fetch)(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new FigmaError((e as Error).name === "TimeoutError" ? "Figma took too long to answer. Try again." : "Couldn't reach Figma. Are you online?");
  }
}
const ask = (at: string, token: string, o: FigmaOptions) => get(`${standIn() ?? API}${at}`, { "X-Figma-Token": token }, o);
const why = async (res: Response): Promise<string> => {
  const said = (await res
    .clone()
    .json()
    .catch(() => null)) as { err?: unknown; message?: unknown } | null;
  return String(said?.err ?? said?.message ?? "");
};

function wait(seconds: number): string {
  if (!(seconds > 0)) return "in a minute";
  if (seconds < 90) return "in a minute";
  if (seconds < 5400) return `in ${Math.round(seconds / 60)} minutes`;
  if (seconds < 36 * 3600) return `in ${Math.round(seconds / 3600)} hours`;
  return `in ${Math.round(seconds / 86400)} days`;
}

/** What Figma's refusal means for the person. */
async function refuse(res: Response): Promise<never> {
  const said = await why(res);
  if (res.status === 429) {
    const few = res.headers.get("x-figma-rate-limit-type") === "low";
    throw new FigmaError(
      `Figma lets you read ${few ? "only a few designs a month with a View or Collab seat" : "only so much at once"}. Try again ${wait(Number(res.headers.get("retry-after")))}, or paste a picture of the frame.`,
    );
  }
  if (res.status === 403 && /scope/i.test(said)) throw new FigmaError("That token can't read files. Make one with file_content:read turned on.", true);
  if (res.status === 401 || (res.status === 403 && /token/i.test(said)))
    throw new FigmaError("Figma doesn't accept that token. It may have expired: make a new one.", true);
  if (res.status === 403 || res.status === 404) throw new FigmaError("Your Figma account can't open that file. Ask its owner to share it with you.");
  throw new FigmaError(`Figma couldn't read that frame (${res.status}). Try again.`);
}

async function answer<T>(at: string, token: string, o: FigmaOptions): Promise<T> {
  const res = await ask(at, token, o);
  if (!res.ok) await refuse(res);
  const body = await bytesOf(res, MAX_LAYERS_BYTES);
  if (!body) throw new FigmaError("That part of the design is too big to read at once. Pick one screen in it.");
  return JSON.parse(body.toString("utf8")) as T;
}

/** The body, or null past `max`. */
async function bytesOf(res: Response, max: number): Promise<Buffer | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.byteLength;
    if (size > max) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** A picture Figma made, from the address it gave. The token is not sent there. */
async function picture(url: string | null | undefined, o: FigmaOptions, max = MAX_FILE_BYTES): Promise<Buffer | null> {
  if (!url || !(url.startsWith("https://") || (standIn() && url.startsWith(`${standIn()}/`)))) return null;
  try {
    const res = await get(url, {}, o);
    return res.ok ? await bytesOf(res, max) : null;
  } catch {
    return null;
  }
}

/** Every layer that shows, those in a drawing left out. */
function* layers(n: FigmaNode): Generator<FigmaNode> {
  yield n;
  if (!isDrawing(n)) for (const k of kidsOf(n)) yield* layers(k);
}

export interface SavedDesign extends Omit<FigmaDesign, "id" | "picture"> {
  file: string;
  outline: string;
  /** The files the outline names, kept beside this. */
  files: string[];
  picture?: string;
}
const place = (id: string, o: FigmaOptions) => path.join(dirOf(o), "figma", id);

/** What was read as `id`, or null when it is gone. */
export async function savedDesign(id: string, o: FigmaOptions = {}): Promise<(SavedDesign & { dir: string }) | null> {
  if (!/^[0-9a-f]{16}$/.test(id)) return null;
  const dir = place(id, o);
  try {
    return { ...(JSON.parse(await readFile(path.join(dir, "design.json"), "utf8")) as SavedDesign), dir };
  } catch {
    return null;
  }
}

async function forgetOld(o: FigmaOptions): Promise<void> {
  const all = path.join(dirOf(o), "figma");
  for (const id of await readdir(all).catch(() => [])) {
    const at = await stat(path.join(all, id)).catch(() => null);
    if (at && Date.now() - at.mtimeMs > KEEP_MS) await rm(path.join(all, id), { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Read the frame a link is to and keep it. Throws a {@link FigmaError}. */
export async function readFigmaDesign(link: string, o: FigmaOptions = {}): Promise<FigmaDesign> {
  const at = parseFigmaLink(link);
  if (!at) throw new FigmaError("That isn't a link to a Figma design.");
  if (!at.nodeId) throw new FigmaError("That link is to a whole file. In Figma, right-click one frame and choose Copy link to selection.");
  const token = readToken(o);
  if (!token) throw new FigmaError("Connect Figma to read this design.", true);
  const id = encodeURIComponent(at.nodeId);
  const read = await answer<{ name?: string; nodes?: Record<string, FigmaEntry | null> }>(`/v1/files/${at.fileKey}/nodes?ids=${id}`, token, o);
  const entry = read.nodes?.[at.nodeId];
  if (!entry?.document) throw new FigmaError("That frame isn't in the file any more. Copy its link again.");
  const top = entry.document;
  const box = top.absoluteBoundingBox;
  if (top.type === "CANVAS" || top.type === "DOCUMENT" || !box?.width || !box.height)
    throw new FigmaError("That link is to a whole page. In Figma, right-click one frame and choose Copy link to selection.");

  const all = [...layers(top)];
  const drawn = all.filter((n) => isDrawing(n));
  const filled = all.filter((n) => pictureOf(n));
  const scale = Math.min(2, MAX_SIDE / Math.max(box.width, box.height));
  // A photo as PNG is too big to send; type and flat color look best as PNG.
  const format = filled.length && box.width * box.height * scale * scale > 1_500_000 ? "jpg" : "png";
  type Drawn = { images?: Record<string, string | null> };
  const none: Drawn = {};
  // Only the layers are needed: without the rest the design still comes, and says what is missing.
  const rest = (path: string) => answer<Drawn>(path, token, o).catch(() => none);
  const wanted = drawn.slice(0, MAX_DRAWINGS);
  const [whole, svgs, fills] = await Promise.all([
    rest(`/v1/images/${at.fileKey}?ids=${id}&format=${format}&scale=${Math.max(0.01, scale).toFixed(3)}`),
    wanted.length ? rest(`/v1/images/${at.fileKey}?ids=${encodeURIComponent(wanted.map((n) => n.id).join(","))}&format=svg`) : none,
    filled.length
      ? answer<{ meta?: Drawn }>(`/v1/files/${at.fileKey}/images`, token, o).then(
          (r) => r.meta ?? none,
          () => none,
        )
      : none,
  ]);

  const files = new Map<string, Buffer>();
  const named = new Map<string, string>();
  const keep = (n: FigmaNode, bytes: Buffer, type: "image/svg+xml" | "image/png" | "image/jpeg" | "image/webp") => {
    const mark = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
    // The same picture or icon twice is one file, under its first name.
    const file = [...files.keys()].find((f) => f.includes(`-${mark}.`)) ?? slugifyAssetName(n.name, type).replace(/^(.{0,40}).*(\.\w+)$/, `$1-${mark}$2`);
    files.set(file, bytes);
    named.set(n.id, file);
  };
  await Promise.all(
    wanted.map(async (n) => {
      const svg = await picture(svgs.images?.[n.id], o);
      if (svg && !svgProblem(svg.toString("utf8"))) keep(n, svg, "image/svg+xml");
    }),
  );
  const refs = [...new Set(filled.map((n) => pictureOf(n)!))];
  await Promise.all(
    refs.slice(0, MAX_PICTURES).map(async (ref) => {
      const bytes = await picture(fills.images?.[ref], o);
      const kind = bytes && sniffScratchImage(bytes);
      if (!bytes || !kind || kind === "gif") return;
      for (const n of filled) if (pictureOf(n) === ref) keep(n, bytes, kind === "jpg" ? "image/jpeg" : `image/${kind}`);
    }),
  );
  const look = await picture(whole.images?.[at.nodeId], o, MAX_EDIT_IMAGE_BYTES);

  const lost = [...drawn, ...filled].filter((n) => !named.has(n.id)).length;
  const left = [...(look ? [] : ["how it looks"]), ...(lost ? [lost === 1 ? "1 picture or icon" : `${lost} pictures and icons`] : [])].join(" and ");
  const saved: SavedDesign = {
    name: top.name,
    w: Math.round(box.width),
    h: Math.round(box.height),
    file: read.name ?? "",
    outline: figmaOutline(entry, named),
    files: [...files.keys()].sort(),
    ...(look ? { picture: `look.${format}` } : {}),
    ...(left ? { left: `Without ${left}: Figma didn't send ${lost > 1 || (lost && !look) ? "them" : "it"}.` } : {}),
  };
  const newId = randomBytes(8).toString("hex");
  const dir = place(newId, o);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await Promise.all([...files].map(([name, bytes]) => writeFile(path.join(dir, name), bytes)));
  if (look) await writeFile(path.join(dir, saved.picture!), look);
  await writeFile(path.join(dir, "design.json"), JSON.stringify(saved));
  void forgetOld(o);
  return {
    id: newId,
    name: saved.name,
    w: saved.w,
    h: saved.h,
    ...(look ? { picture: { mediaType: format === "jpg" ? ("image/jpeg" as const) : ("image/png" as const), data: look.toString("base64") } } : {}),
    ...(saved.left ? { left: saved.left } : {}),
  };
}
