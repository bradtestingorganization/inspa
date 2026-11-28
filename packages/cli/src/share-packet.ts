/**
 * Review packet upload payload (#1074): the exact body `POST /api/workspaces/:id/packets`
 * (#662, cloud/src/routes/packets.ts) accepts, built from a design session:
 *
 *   { manifest: {title, sessionId, createdAt, generatedAt, steps, notes},
 *     images: [{name: "3-after-page.png", data: "<base64>"}] }
 *
 * It reuses the local review file's capture (#575, `collectReviewData` in @inspa/core),
 * so `inspa share` and the Cloud upload show the same steps, notes and screenshots.
 *
 * MISSION principle 4: only prompts, summaries, notes, component + path labels and
 * screenshots. No source, diffs or file contents (the capture never reads them, and
 * Inspa Cloud's share-packet.test.ts checks the payload against the Cloud's own validator).
 *
 * The payload always fits the Cloud's limits (cloud/src/packets/manifest.ts
 * `MANIFEST_LIMITS`, images.ts, routes/packets.ts `PACKET_BODY_LIMIT`): over-long text is
 * cut with "…", extra steps/notes/images are left out, and `dropped` says what was cut so
 * the CLI can tell the designer. Two whole-payload limits are enforced too:
 *  - the serialized manifest (1 MB): prompts/summaries/notes are shortened further, then
 *    the last steps and notes are left out, until it fits;
 *  - the request body (64 MB): screenshots are left out in this order until it fits:
 *    element close-ups, then unpicked variant options, then page shots — each from the
 *    last step backwards, so the start of the session keeps its pictures.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { collectReviewData, type ReviewData, type ReviewImage, type ReviewStep, type Session } from "@inspa/core";

/** Mirrors the Cloud's MANIFEST_LIMITS (#662); Inspa Cloud's share-packet.test.ts fails if they drift. */
export const PACKET_LIMITS = {
  steps: 200,
  notes: 500,
  imagesPerStep: 8,
  alsoPerStep: 20,
  title: 200,
  prompt: 4000,
  summary: 4000,
  noteText: 4000,
  element: 300,
  route: 500,
  kind: 40,
  at: 40,
  sessionId: 100,
  /** Cloud's MAX_IMAGE_BYTES. */
  imageBytes: 5 * 1024 * 1024,
  /** Cloud's MAX_IMAGES_PER_PACKET. */
  images: 400,
  /** Cloud's serialized manifest size limit (MANIFEST_LIMITS.bytes). */
  bytes: 1024 * 1024,
  /** Cloud's PACKET_BODY_LIMIT: the whole upload request body (JSON, base64 screenshots). */
  bodyBytes: 64 * 1024 * 1024,
} as const;

/** Text caps tried, in order, when the manifest is over PACKET_LIMITS.bytes. */
const TEXT_CAPS = [PACKET_LIMITS.prompt, 2000, 1000, 500, 200] as const;

export interface PacketUploadStep {
  n: number;
  kind?: string;
  prompt?: string;
  summary?: string;
  element?: string;
  also?: string[];
  route?: string;
  at?: string;
  designCheck?: { findings: number; withSuggestion?: number };
  images?: string[];
}

export interface PacketUploadNote {
  n: number;
  element: string;
  route?: string;
  text: string;
  detached?: boolean;
}

export interface PacketUploadManifest {
  title: string;
  sessionId?: string;
  createdAt?: string;
  generatedAt?: string;
  steps: PacketUploadStep[];
  notes: PacketUploadNote[];
}

export interface PacketUploadImage {
  /** Plain file name, e.g. `3-after-page.png`. */
  name: string;
  /** Base64 of the PNG bytes (no `data:` prefix). */
  data: string;
}

/** The request body for `POST /api/workspaces/:id/packets`. */
export interface PacketUploadBody {
  manifest: PacketUploadManifest;
  images: PacketUploadImage[];
}

export interface PacketUpload {
  body: PacketUploadBody;
  /** UTF-8 size of `JSON.stringify(body)`. */
  bytes: number;
  /** What had to be left out or shortened to fit the Cloud's limits (empty when nothing). */
  dropped: string[];
}

const ELLIPSIS = "…";

function cut(text: string | undefined, max: number, what: string, dropped: Set<string>): string | undefined {
  if (text === undefined) return undefined;
  if (text.length <= max) return text;
  dropped.add(what);
  return text.slice(0, max - ELLIPSIS.length) + ELLIPSIS;
}

/** The base64 part of a `data:image/png;base64,…` URI. */
function base64Of(img: ReviewImage): string {
  const i = img.src.indexOf(",");
  return i >= 0 ? img.src.slice(i + 1) : img.src;
}

/** How willingly a screenshot is given up to fit the body limit: higher goes first. */
type ShotTier = 0 | 1 | 2;
interface ShotCandidate {
  name: string;
  img: ReviewImage;
  tier: ShotTier;
  /** Index of the step it belongs to (later steps lose theirs first). */
  step: number;
}

/** A step's screenshots, in the order a reviewer reads them: before, after, then variant options (picked first). */
function stepImages(s: ReviewStep): { name: string; img: ReviewImage; tier: ShotTier }[] {
  const out: { name: string; img: ReviewImage; tier: ShotTier }[] = [];
  for (const side of ["before", "after"] as const) {
    const v = s[side];
    if (v?.page) out.push({ name: `${s.n}-${side}-page.png`, img: v.page, tier: 0 });
    if (v?.element) out.push({ name: `${s.n}-${side}-element.png`, img: v.element, tier: 2 });
  }
  const opts = [...(s.options ?? [])].sort((a, b) => Number(!!b.picked) - Number(!!a.picked));
  for (const o of opts) {
    if (o.page && /^[a-z]{1,3}$/.test(o.letter)) out.push({ name: `${s.n}-option-${o.letter}.png`, img: o.page, tier: o.picked ? 0 : 1 });
  }
  return out;
}

const manifestBytes = (m: PacketUploadManifest) => Buffer.byteLength(JSON.stringify(m), "utf8");

/** The manifest (with every candidate screenshot named) for a text cap and step/note counts. */
function buildManifest(
  data: ReviewData,
  textCap: number,
  stepCount: number,
  noteCount: number,
  dropped: Set<string>,
): { manifest: PacketUploadManifest; shots: ShotCandidate[] } {
  const L = PACKET_LIMITS;
  const shots: ShotCandidate[] = [];
  const manifestSteps = data.steps.slice(0, stepCount).map((s, step): PacketUploadStep => {
    const names: string[] = [];
    for (const { name, img, tier } of stepImages(s)) {
      if (names.length >= L.imagesPerStep) {
        dropped.add(`screenshots beyond ${L.imagesPerStep} per step`);
        break;
      }
      if (img.bytes > L.imageBytes) {
        dropped.add(`screenshots over ${L.imageBytes / 1024 / 1024} MB`);
        continue;
      }
      names.push(name);
      shots.push({ name, img, tier, step });
    }
    let also = s.also?.map((a) => cut(a, L.element, "long element labels", dropped)!);
    if (also && also.length > L.alsoPerStep) {
      dropped.add(`elements beyond ${L.alsoPerStep} per step`);
      also = also.slice(0, L.alsoPerStep);
    }
    const out: PacketUploadStep = { n: s.n, kind: cut(s.kind, L.kind, "long step kinds", dropped) };
    const prompt = cut(s.prompt, Math.min(L.prompt, textCap), "long prompts", dropped);
    if (prompt !== undefined) out.prompt = prompt;
    const summary = cut(s.summary, Math.min(L.summary, textCap), "long summaries", dropped);
    if (summary !== undefined) out.summary = summary;
    const element = cut(s.element, L.element, "long element labels", dropped);
    if (element !== undefined) out.element = element;
    if (also?.length) out.also = also;
    const route = cut(s.route, L.route, "long routes", dropped);
    if (route !== undefined) out.route = route;
    if (s.at && s.at.length <= L.at) out.at = s.at;
    if (names.length) out.images = names;
    return out;
  });
  const manifestNotes = data.notes.slice(0, noteCount).map((x): PacketUploadNote => {
    const out: PacketUploadNote = {
      n: x.n,
      // The Cloud requires a non-empty element label; a note always has one, but don't fail if not.
      element: cut(x.element.trim() || "(page)", L.element, "long element labels", dropped)!,
      text: cut(x.text.trim() ? x.text : "(empty note)", Math.min(L.noteText, textCap), "long notes", dropped)!,
    };
    const route = cut(x.route, L.route, "long routes", dropped);
    if (route !== undefined) out.route = route;
    if (x.detached) out.detached = true;
    return out;
  });
  const title = cut(data.name.trim() || "Design session", L.title, "a long session name", dropped)!;
  const manifest: PacketUploadManifest = { title, steps: manifestSteps, notes: manifestNotes };
  if (data.sessionId && data.sessionId.length <= L.sessionId) manifest.sessionId = data.sessionId;
  if (data.createdAt && data.createdAt.length <= L.at) manifest.createdAt = data.createdAt;
  if (data.generatedAt && data.generatedAt.length <= L.at) manifest.generatedAt = data.generatedAt;
  return { manifest, shots };
}

/** Build the upload body from already-collected review data (pure; no file system). */
export function packetUploadFromReviewData(data: ReviewData): PacketUpload {
  const L = PACKET_LIMITS;
  const manifestLimit = `${L.bytes / 1024 / 1024} MB manifest limit`;
  const bodyLimit = `${L.bodyBytes / 1024 / 1024} MB upload limit`;
  let stepCount = Math.min(data.steps.length, L.steps);
  let noteCount = Math.min(data.notes.length, L.notes);
  const fixed = new Set<string>();
  if (data.steps.length > L.steps) fixed.add(`steps after the first ${L.steps}`);
  if (data.notes.length > L.notes) fixed.add(`notes after the first ${L.notes}`);

  // 1. Fit the manifest: shorter text first, then fewer steps/notes (from the end).
  let dropped = new Set(fixed);
  let built = buildManifest(data, L.prompt, stepCount, noteCount, dropped);
  for (const cap of TEXT_CAPS.slice(1)) {
    if (manifestBytes(built.manifest) <= L.bytes) break;
    dropped = new Set(fixed);
    dropped.add(`prompts, summaries and notes shortened to ${cap} characters (${manifestLimit})`);
    built = buildManifest(data, cap, stepCount, noteCount, dropped);
  }
  const textCap: number = TEXT_CAPS[TEXT_CAPS.length - 1] ?? 200;
  const fitted = new Set(dropped);
  while (manifestBytes(built.manifest) > L.bytes && stepCount + noteCount > 0) {
    // Drop from whichever list is longer, roughly halving the overshoot each pass.
    const over = manifestBytes(built.manifest) / L.bytes;
    const keep = (n: number) => Math.min(n - 1, Math.floor(n / over));
    if (stepCount >= noteCount) stepCount = Math.max(0, keep(stepCount));
    else noteCount = Math.max(0, keep(noteCount));
    dropped = new Set(fitted);
    if (stepCount < Math.min(data.steps.length, L.steps)) dropped.add(`steps after the first ${stepCount} (${manifestLimit})`);
    if (noteCount < Math.min(data.notes.length, L.notes)) dropped.add(`notes after the first ${noteCount} (${manifestLimit})`);
    built = buildManifest(data, textCap, stepCount, noteCount, dropped);
  }
  const { manifest, shots } = built;

  // 2. Pick screenshots: at most L.images and within L.bodyBytes, keeping the most useful.
  // The manifest still names every candidate, so its size here is an upper bound.
  let budget = Buffer.byteLength(JSON.stringify({ manifest, images: [] }), "utf8");
  const ranked = [...shots].sort((a, b) => a.tier - b.tier || a.step - b.step);
  const kept = new Set<ShotCandidate>();
  const reasons: Record<ShotTier, string> = {
    2: `element close-up screenshots (${bodyLimit})`,
    1: `unpicked variant screenshots (${bodyLimit})`,
    0: `page screenshots of later steps (${bodyLimit})`,
  };
  for (const c of ranked) {
    if (kept.size >= L.images) {
      dropped.add(`screenshots beyond ${L.images} per packet`);
      continue;
    }
    const cost = Buffer.byteLength(JSON.stringify({ name: c.name, data: base64Of(c.img) }), "utf8") + (kept.size ? 1 : 0);
    if (budget + cost > L.bodyBytes) {
      dropped.add(reasons[c.tier]);
      continue;
    }
    budget += cost;
    kept.add(c);
  }
  const images: PacketUploadImage[] = shots.filter((c) => kept.has(c)).map((c) => ({ name: c.name, data: base64Of(c.img) }));
  const keptNames = new Set(images.map((i) => i.name));
  for (const step of manifest.steps) {
    if (!step.images) continue;
    step.images = step.images.filter((n) => keptNames.has(n));
    if (!step.images.length) delete step.images;
  }
  const body: PacketUploadBody = { manifest, images };
  return { body, bytes: Buffer.byteLength(JSON.stringify(body), "utf8"), dropped: [...dropped] };
}

/** Build the `POST /api/workspaces/:id/packets` body for a design session (reads `.inspa/` only). */
export async function buildPacketUpload(session: Session, opts: { now?: Date } = {}): Promise<PacketUpload> {
  return packetUploadFromReviewData(await collectReviewData(session, opts.now));
}

/**
 * Write a payload to `dir` for inspection (`inspa share --dry-run`): `manifest.json`
 * (what the Cloud stores as text), `images/<name>.png` (each screenshot as a file) and
 * `upload.json` (the exact request body). Returns the files written.
 */
export async function writePacketUpload(dir: string, upload: PacketUpload): Promise<string[]> {
  await mkdir(join(dir, "images"), { recursive: true });
  const files: string[] = [];
  const put = async (path: string, data: string | Buffer) => {
    await writeFile(path, data);
    files.push(path);
  };
  await put(join(dir, "manifest.json"), JSON.stringify(upload.body.manifest, null, 2) + "\n");
  for (const img of upload.body.images) await put(join(dir, "images", img.name), Buffer.from(img.data, "base64"));
  await put(join(dir, "upload.json"), JSON.stringify(upload.body));
  return files;
}
