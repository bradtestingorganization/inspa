/**
 * A draft's intent record (#29): `inspa/drafts/<name>/intent.md`, how the draft came to be. The
 * agent that later builds the real screen reads it first, and the hand-off shows it. The format is
 * in `docs/drafts.md` ("intent.md"), from the master doc's MODE-Drafts board:
 *
 * ```
 * ---
 * draft: welcome
 * status: picked B
 * by: Maya, with Claude Code
 * references: [onboarding-ref.png, linear.app/welcome]
 * ---
 * ## Asked
 * "First screen after sign-up. Calm, one action, show the
 *  dashboard is already full of their data."
 * ## Takes
 * A  stat-first, two cards      # rejected: "too busy"
 * B  big preview, one button    # picked, 3 votes to 1
 * ## Off-system
 * --radius-xl: 20px  proposed token, not in tokens.css
 * ```
 *
 * This is the file's only reader ({@link parseIntent}, {@link readIntent}) and writer
 * ({@link formatIntent}, {@link writeIntent}); callers change a record with the small updaters
 * ({@link withTake}, {@link withPick}, {@link withReference}, {@link withOffSystem}, {@link withStatus}).
 * `draft-record.ts` calls them for what happens to a draft (asked, takes, a pick, a promotion).
 *
 * People edit this file by hand, so a parsed record keeps the text it came from (`source`) and
 * {@link formatIntent} rewrites only what the record changed: front-matter keys and sections it
 * does not know, comments, blank lines and the spacing of untouched lines come back as they were.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DRAFT_INTENT_FILE, draftDir, ensureDesignWorkspace, isDraftName } from "./design-workspace.js";
import { markInspaWrite } from "./write-marks.js";

/** The rungs of the ladder a draft climbs: sketch → draft → proposal → handed-off. */
export const DRAFT_STAGES = ["sketch", "draft", "proposal", "handed-off"] as const;
export type DraftStage = (typeof DRAFT_STAGES)[number];
/** The `status:` value: a stage, or `picked <letter>` once a take is picked. */
export type IntentStatus = DraftStage | `picked ${string}`;

/**
 * One take: its letter (the file `A.tsx`), a short summary, an optional link to its screenshot
 * (`[shot](shots/A.png)` after the summary, #305) and an optional verdict note after `#`.
 */
export interface IntentTake {
  letter: string;
  summary: string;
  /** The take's shot, relative to the draft folder (`shots/A.png`); written as `[shot](shots/A.png)`. */
  shot?: string;
  note?: string;
}

/**
 * One vote in a pick (E15 › RN-13 "A vote", #657): the take it went to, who cast it and, optionally, why.
 * Written as `<letter>  <who>  # <reason>` under `## Votes`.
 */
export interface IntentVote {
  letter: string;
  who?: string;
  reason?: string;
}

/** A value the draft uses that the design system does not have: a proposed token. */
export interface IntentOffSystem {
  token: string;
  value: string;
  note?: string;
}

export interface IntentRecord {
  /** The draft's name, its folder under `inspa/drafts/`. Empty when the file does not say. */
  draft: string;
  status?: IntentStatus;
  /** Who made it, as written (`Maya, with Claude Code`). */
  by?: string;
  /** Images, URLs and files the draft was made from. */
  references: string[];
  /** What the pick is judged on (RN-13: "pick for: scannability, fewer clicks"), set before ×3 or later (#657). */
  criteria?: string[];
  /** When the pick was made, an ISO time (`picked-at:`, #657). */
  pickedAt?: string;
  /** The History step the pick made (`picked-step:`, #657): a step number of {@link IntentRecord.pickedSession}. */
  pickedStep?: number;
  /** The design (session id) the pick's step is in (`picked-session:`, #657). */
  pickedSession?: string;
  /** What was asked, the prompt as it was typed. */
  asked?: string;
  takes: IntentTake[];
  offSystem: IntentOffSystem[];
  /** The votes cast in the pick, in order (`## Votes`, #657). */
  votes?: IntentVote[];
  /**
   * The file this record was parsed from. {@link formatIntent} keeps every part of it the record
   * leaves unchanged. Records made from scratch have none.
   */
  source?: string;
}

const TAKE_LETTER = /^[A-Z]$/;
/** A `#` with a space or the line's edge on both sides: where a take line's note starts. */
const LONE_HASH = /(^|\s)#(\s|$)/;
const OFF_TOKEN = /^[^\s:]+$/;
const PICKED = /^picked ([A-Z])$/;
/** A take line's shot link at the end of its summary: `[shot](shots/A.png)`. */
const SHOT_LINK = /(^|\s)\[shot\]\(([^()\s]+)\)$/;
/** A shot path a link can carry: no spaces, brackets or parentheses, and not empty. */
const SHOT_PATH = /^[^()[\]\s]+$/;
/** The status once sections of several takes were mixed into one (flow-level options, #232). */
export const PICKED_MIX = "picked mix";

/** True for a `status:` value inspa knows: a stage, `picked <A-Z>` or `picked mix`. */
export function isIntentStatus(v: unknown): v is IntentStatus {
  return typeof v === "string" && ((DRAFT_STAGES as readonly string[]).includes(v) || PICKED.test(v) || v === PICKED_MIX);
}

/** The letter of the picked take when the status is `picked <letter>`, else undefined (`picked mix` too). */
export function pickedTake(record: Pick<IntentRecord, "status">): string | undefined {
  return PICKED.exec(record.status ?? "")?.[1];
}

// ---------------------------------------------------------------------------------------------
// Updaters: no I/O, never change the record they are given.

/**
 * Add a take, or replace the take with the same letter where it stands. A take given without a
 * `shot` keeps the shot link the record already has for that letter ({@link withTakeShot} drops one).
 */
export function withTake(record: IntentRecord, take: IntentTake): IntentRecord {
  if (!TAKE_LETTER.test(take.letter)) throw new Error(`Not a take letter: ${JSON.stringify(take.letter)} (use one capital letter)`);
  oneLine(take.summary, "A take's summary");
  // A `#` on its own starts the verdict note, so a summary holding one would not read back.
  if (LONE_HASH.test(take.summary)) throw new Error(`A take's summary cannot hold a lone "#": ${JSON.stringify(take.summary)}`);
  if (take.note !== undefined) oneLine(take.note, "A take's note");
  if (take.shot !== undefined) shotPath(take.shot);
  const i = record.takes.findIndex((x) => x.letter === take.letter);
  const shot = take.shot ?? record.takes[i]?.shot;
  const t = normTake(shot === undefined ? take : { ...take, shot });
  return { ...record, takes: i >= 0 ? record.takes.map((x, j) => (j === i ? t : x)) : [...record.takes, t] };
}

/**
 * Pick a take: the status becomes `picked <letter>` and the take's note `picked, <why>` (or
 * `picked`). A take an earlier pick marked loses that note. Throws when there is no such take.
 */
export function withPick(record: IntentRecord, letter: string, why?: string): IntentRecord {
  if (!record.takes.some((t) => t.letter === letter)) throw new Error(`No take ${JSON.stringify(letter)} to pick`);
  if (why !== undefined) oneLine(why, "Why a take was picked");
  const reason = why?.trim();
  const takes = record.takes.map((t) => {
    if (t.letter === letter) return normTake({ ...t, note: reason ? `picked, ${reason}` : "picked" });
    return t.note !== undefined && /^picked\b/i.test(t.note) ? normTake({ letter: t.letter, summary: t.summary, ...(t.shot ? { shot: t.shot } : {}) }) : t;
  });
  return { ...record, status: `picked ${letter}`, takes };
}

/**
 * Link take `letter`'s screenshot from its `## Takes` line (`shot`, relative to the draft folder:
 * `shots/A.png`), or drop the link when `shot` is undefined. A letter the record has no take for
 * is left alone: a shot never adds a take line.
 */
export function withTakeShot(record: IntentRecord, letter: string, shot: string | undefined): IntentRecord {
  const i = record.takes.findIndex((t) => t.letter === letter);
  const t = record.takes[i];
  if (!t) return record;
  if (shot !== undefined) shotPath(shot);
  if (t.shot === shot) return record;
  const { shot: _old, ...rest } = t;
  const next = normTake(shot === undefined ? rest : { ...rest, shot });
  return { ...record, takes: record.takes.map((x, j) => (j === i ? next : x)) };
}

function shotPath(v: string): void {
  if (typeof v !== "string" || !SHOT_PATH.test(v)) throw new Error(`Not a shot path: ${JSON.stringify(v)} (no spaces or brackets)`);
}

/** Add a reference (an image, URL or file) unless it is there already. */
export function withReference(record: IntentRecord, ref: string): IntentRecord {
  oneLine(ref, "A reference");
  const r = ref.trim();
  if (!r) throw new Error("A reference cannot be empty");
  return record.references.includes(r) ? record : { ...record, references: [...record.references, r] };
}

/**
 * Add a proposed token to `## Off-system`, or replace the one with the same token where it stands.
 * A run of spaces in the value becomes one space, because two spaces start the note.
 */
export function withOffSystem(record: IntentRecord, item: IntentOffSystem): IntentRecord {
  if (typeof item.token !== "string" || !OFF_TOKEN.test(item.token.trim()))
    throw new Error(`Not a token name: ${JSON.stringify(item.token)} (no spaces or ":")`);
  oneLine(item.value, "A proposed token's value");
  if (item.note !== undefined) oneLine(item.note, "A proposed token's note");
  const o = normOff(item);
  if (!o.value) throw new Error(`The proposed token ${o.token} needs a value`);
  const i = record.offSystem.findIndex((x) => x.token === o.token);
  return { ...record, offSystem: i >= 0 ? record.offSystem.map((x, j) => (j === i ? o : x)) : [...record.offSystem, o] };
}

/** Set the pick's criteria (RN-13): trimmed, one line each, empty ones and repeats dropped. */
export function withCriteria(record: IntentRecord, criteria: readonly string[]): IntentRecord {
  const out: string[] = [];
  for (const c of criteria) {
    oneLine(c, "A criterion");
    const t = c.trim().replace(/\s+/g, " ");
    if (t && !out.includes(t)) out.push(t);
  }
  return { ...record, criteria: out };
}

/** Add a vote to `## Votes`. Throws on a letter the record has no take for. */
export function withVote(record: IntentRecord, vote: IntentVote): IntentRecord {
  if (!record.takes.some((t) => t.letter === vote.letter)) throw new Error(`No take ${JSON.stringify(vote.letter)} to vote for`);
  if (vote.who !== undefined) oneLine(vote.who, "Who voted");
  if (vote.reason !== undefined) oneLine(vote.reason, "A vote's reason");
  if (vote.who !== undefined && LONE_HASH.test(vote.who)) throw new Error(`Who voted cannot hold a lone "#": ${JSON.stringify(vote.who)}`);
  return { ...record, votes: [...(record.votes ?? []), normVote(vote)] };
}

/** Stamp when the pick was made (an ISO time). */
export function withPickedAt(record: IntentRecord, at: string): IntentRecord {
  oneLine(at, "When the pick was made");
  if (Number.isNaN(Date.parse(at))) throw new Error(`Not a time: ${JSON.stringify(at)}`);
  return { ...record, pickedAt: at.trim() };
}

/**
 * Stamp the History step the pick made: its number and, when known, the design (session id) it is in. Throws on a
 * step that is not a whole number from 0, or a session id that is not one plain word.
 */
export function withPickedStep(record: IntentRecord, step: number, session?: string): IntentRecord {
  if (!Number.isInteger(step) || step < 0 || step > 999_999_999) throw new Error(`Not a step number: ${JSON.stringify(step)}`);
  const s = session?.trim();
  if (s !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)) throw new Error(`Not a session id: ${JSON.stringify(session)}`);
  return { ...record, pickedStep: step, ...(s ? { pickedSession: s } : {}) };
}

/** Set the status. Throws on a value that is not a stage or `picked <letter>`. */
export function withStatus(record: IntentRecord, status: IntentStatus): IntentRecord {
  if (!isIntentStatus(status))
    throw new Error(`Not a draft status: ${JSON.stringify(status)} (use ${DRAFT_STAGES.join(", ")}, "picked <letter>" or "${PICKED_MIX}")`);
  return { ...record, status };
}

function oneLine(v: string, what: string): void {
  if (typeof v !== "string" || /[\r\n]/.test(v)) throw new Error(`${what} must be one line`);
}

// ---------------------------------------------------------------------------------------------
// Files.

/** `inspa/drafts/<name>/intent.md` parsed, or undefined when the draft has none. Throws on a bad name. */
export function readIntent(root: string, name: string): IntentRecord | undefined {
  const file = path.join(draftDir(root, name), DRAFT_INTENT_FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  return parseIntent(text);
}

/**
 * Write `inspa/drafts/<name>/intent.md` (creating the design workspace and the draft folder when
 * needed) and return the record as written, so the next update keeps the same file. A record
 * with no `draft` gets `name`; one that names another draft is refused, as is a bad name.
 */
export function writeIntent(root: string, name: string, record: IntentRecord): IntentRecord {
  if (!isDraftName(name)) throw new Error(`Not a draft name: ${JSON.stringify(name)} (use lower-case letters, digits and hyphens)`);
  if (record.draft && record.draft !== name) throw new Error(`The intent record is for draft ${JSON.stringify(record.draft)}, not ${JSON.stringify(name)}`);
  ensureDesignWorkspace(root);
  const dir = draftDir(root, name);
  mkdirSync(dir, { recursive: true });
  const text = formatIntent(record.draft ? record : { ...record, draft: name });
  // A temp file renamed over the old one, so a reader never sees half a file.
  const file = path.join(dir, DRAFT_INTENT_FILE);
  const tmp = `${file}.inspa-${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, "utf8");
    markInspaWrite(file);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return parseIntent(text);
}

// ---------------------------------------------------------------------------------------------
// The file, split into the parts the record maps to. Every part keeps its raw text, line ends
// included, so whatever the record does not change is written back as it was.

type FmKey = "draft" | "status" | "by" | "references" | "criteria" | "picked-at" | "picked-step" | "picked-session";
const FM_KEYS: readonly FmKey[] = ["draft", "status", "by", "references", "criteria", "picked-at", "picked-step", "picked-session"];
/** Front-matter keys whose value is a list (`[a, b]`, or one `- item` per line). */
const FM_LISTS: ReadonlySet<FmKey> = new Set<FmKey>(["references", "criteria"]);
type SectionKey = "asked" | "takes" | "votes" | "off-system";
const SECTIONS: readonly SectionKey[] = ["asked", "takes", "votes", "off-system"];
const SECTION_TITLE: Record<SectionKey, string> = { asked: "Asked", takes: "Takes", votes: "Votes", "off-system": "Off-system" };

/** A front-matter key with its continuation lines, or a line that is not a key (blank, comment). */
interface Part {
  key?: string;
  text: string;
}
interface Split {
  fm?: { open: string; entries: Part[]; close: string };
  /** The body: what comes before the first `##` heading (no key), then one part per section. */
  sections: Part[];
}

const linesOf = (s: string): string[] => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const bare = (l: string): string => l.replace(/\r?\n?$/, "");
const eolOf = (l: string): string => (l.endsWith("\r\n") ? "\r\n" : l.endsWith("\n") ? "\n" : "");
const blank = (l: string): boolean => bare(l).trim() === "";
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Join parts, adding a line end after any part that lacks one (only a file's last line can). */
function cat(parts: readonly string[]): string {
  let out = "";
  for (const p of parts) {
    if (!p) continue;
    if (out && !out.endsWith("\n")) out += "\n";
    out += p;
  }
  return out;
}

const sectionKey = (heading: string): string =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
const isFmKey = (k: string | undefined): k is FmKey => (FM_KEYS as readonly string[]).includes(k ?? "");
const isSectionKey = (k: string | undefined): k is SectionKey => (SECTIONS as readonly string[]).includes(k ?? "");

function split(text: string): Split {
  const ls = linesOf(text);
  let i = 0;
  let fm: Split["fm"];
  const top = ls[0];
  if (top !== undefined && bare(top).trimEnd() === "---") {
    const end = ls.findIndex((l, j) => j > 0 && bare(l).trimEnd() === "---");
    if (end > 0) {
      const entries: Part[] = [];
      for (const l of ls.slice(1, end)) {
        const key = /^([A-Za-z_][\w-]*)\s*:/.exec(bare(l))?.[1];
        const last = entries[entries.length - 1];
        // `  - item` and other indented lines belong to the key above them.
        if (!key && last?.key && !blank(l) && /^[\s-]/.test(l)) last.text += l;
        else entries.push({ key, text: l });
      }
      fm = { open: top, entries, close: ls[end] ?? "" };
      i = end + 1;
    }
  }
  const sections: Part[] = [];
  let cur: Part = { text: "" };
  for (const l of ls.slice(i)) {
    const h = /^##\s+(.*)$/.exec(bare(l));
    if (h) {
      if (cur.text) sections.push(cur);
      cur = { key: sectionKey(h[1] ?? ""), text: l };
    } else cur.text += l;
  }
  if (cur.text) sections.push(cur);
  return { fm, sections };
}

/** Insert a known part before the first known part that comes after it, else after the last known one, else at the end. */
function insertKnown(out: Array<{ text: string; known?: string }>, key: string, text: string, order: readonly string[]): void {
  const rank = order.indexOf(key);
  let at = out.findIndex((e) => e.known !== undefined && order.indexOf(e.known) > rank);
  if (at < 0) {
    const last = out.reduce((n, e, j) => (e.known !== undefined ? j : n), -1);
    at = last >= 0 ? last + 1 : out.length;
  }
  out.splice(at, 0, { text, known: key });
}

// ---- Front matter -----------------------------------------------------------------------------

/** Where a `#` comment starts in a front-matter value (YAML: a `#` after whitespace, outside quotes), else -1. */
function commentAt(v: string): number {
  let q = "";
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (q) {
      if (c === "\\" && q === '"') i++;
      else if (c === q) q = "";
      continue;
    }
    if ((c === '"' || c === "'") && (i === 0 || /[\s,[]/.test(v[i - 1] ?? ""))) q = c;
    else if (c === "#" && (i === 0 || /\s/.test(v[i - 1] ?? ""))) return i;
  }
  return -1;
}

/** A value and its trailing comment, the comment with the whitespace before it (`   # note`). */
function splitComment(v: string): [string, string] {
  const k = commentAt(v);
  const val = k < 0 ? v : v.slice(0, k);
  const ws = /\s*$/.exec(val)?.[0] ?? "";
  return [val.slice(0, val.length - ws.length), k < 0 ? "" : ws + v.slice(k)];
}

function unquote(s: string): string {
  const t = s.trim();
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) {
    try {
      return JSON.parse(t) as string;
    } catch {
      return t.slice(1, -1);
    }
  }
  if (/^'(?:[^']|'')*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
  return t;
}

/** The items of a flow list's inside (`a, "b, c"`), split on commas outside quotes. */
function splitFlow(inner: string): string[] {
  const items: string[] = [];
  let cur = "";
  let q = "";
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (q) {
      cur += c;
      if (c === "\\" && q === '"') cur += inner[++i] ?? "";
      else if (c === q) q = "";
      continue;
    }
    if ((c === '"' || c === "'") && cur.trim() === "") q = c;
    if (c === ",") {
      items.push(cur);
      cur = "";
    } else cur += c;
  }
  items.push(cur);
  return items.map(unquote).filter(Boolean);
}

function fmFirstValue(text: string): [string, string] {
  const first = bare(linesOf(text)[0] ?? "");
  return splitComment(first.slice(first.indexOf(":") + 1));
}

/** A known key's value as the record holds it; undefined when empty (or, for status, not one inspa knows). */
function readFm(key: FmKey, text: string): string | string[] | undefined {
  const [v] = fmFirstValue(text);
  if (FM_LISTS.has(key)) {
    const s = v.trim();
    let items: string[];
    if (s.startsWith("[")) items = splitFlow(s.endsWith("]") ? s.slice(1, -1) : s.slice(1));
    else if (s) items = [unquote(s)].filter(Boolean);
    else {
      items = linesOf(text)
        .slice(1)
        .map((l) => /^\s*-\s+(.*)$/.exec(bare(l))?.[1])
        .filter((m): m is string => m !== undefined)
        .map((m) => unquote(splitComment(m)[0]))
        .filter(Boolean);
    }
    return items.length ? items : undefined;
  }
  const s = unquote(v);
  if (key === "status") return isIntentStatus(s) ? s : undefined;
  // Like an unknown status: a step that is not a whole number is kept in the file and left out of the record.
  if (key === "picked-step") return /^\d{1,9}$/.test(s) ? s : undefined;
  return s || undefined;
}

function wantFm(r: IntentRecord, key: FmKey): string | string[] | undefined {
  if (key === "references") return r.references?.length ? r.references : undefined;
  if (key === "criteria") return r.criteria?.length ? r.criteria : undefined;
  if (key === "picked-at") return r.pickedAt || undefined;
  if (key === "picked-step") return r.pickedStep === undefined ? undefined : String(r.pickedStep);
  if (key === "picked-session") return r.pickedSession || undefined;
  return r[key] || undefined;
}

const scalar = (v: string): string => (/^["'[\]{}#&*!|>%@`-]|\s#|^\s|\s$|[\r\n]/.test(v) ? JSON.stringify(v) : v);
const flowItem = (v: string): string => (/^["'#]|[,[\]]|\s#|^\s|\s$|[\r\n]/.test(v) ? JSON.stringify(v) : v);

function fmLine(key: FmKey, want: string | string[], comment = ""): string {
  const v = Array.isArray(want) ? `[${want.map(flowItem).join(", ")}]` : key === "status" ? want : scalar(want);
  return `${key}: ${v}${comment}`;
}

function formatFrontMatter(r: IntentRecord, fm: Split["fm"]): string {
  const out: Array<{ text: string; known?: string }> = [];
  const present = new Set<FmKey>();
  for (const e of fm?.entries ?? []) {
    if (!isFmKey(e.key) || present.has(e.key)) {
      out.push({ text: e.text });
      continue;
    }
    const key = e.key;
    present.add(key);
    const want = wantFm(r, key);
    if (same(readFm(key, e.text), want)) out.push({ text: e.text, known: key });
    else if (want !== undefined) {
      // A changed line keeps a comment it had (`status: draft   # sketch | draft | ...`) and the
      // indented lines under it, except a list's `- item` lines, which the new `[...]` replaces.
      const [first = "", ...rest] = linesOf(e.text);
      const comment = fmFirstValue(e.text)[1];
      const kept = rest.filter((l) => !(Array.isArray(want) && /^\s*-\s/.test(l)));
      out.push({ text: cat([fmLine(key, want, comment) + (eolOf(first) || "\n"), ...kept]), known: key });
    }
  }
  for (const key of FM_KEYS) {
    const want = wantFm(r, key);
    if (!present.has(key) && want !== undefined) insertKnown(out, key, `${fmLine(key, want)}\n`, FM_KEYS);
  }
  if (!fm && !out.length) return "";
  return cat([fm?.open ?? "---\n", ...out.map((e) => e.text), fm?.close ?? "---\n"]);
}

// ---- Sections ---------------------------------------------------------------------------------

/** A section's heading line, its content lines and the blank lines after them. */
function sectionParts(text: string | undefined, key: SectionKey): { head: string; content: string[]; trail: string[] } {
  if (text === undefined) return { head: `## ${SECTION_TITLE[key]}\n`, content: [], trail: [] };
  const [head = "", ...body] = linesOf(text);
  let end = body.length;
  while (end > 0 && blank(body[end - 1] ?? "")) end--;
  return { head, content: body.slice(0, end), trail: body.slice(end) };
}

function normTake(t: IntentTake): IntentTake {
  const note = t.note?.trim();
  // A lone `#` would start the note when the line is read back (withTake refuses one; a record
  // built by hand loses it here).
  let summary = t.summary.replace(/(^|\s)#(?=\s|$)/g, "").trim();
  let shot = t.shot;
  // A shot link at the end of the summary is the take's shot (a parsed line); one given as `shot` wins.
  const link = SHOT_LINK.exec(summary);
  if (link) {
    summary = summary.slice(0, link.index).trim();
    shot ??= link[2];
  }
  return { letter: t.letter, summary, ...(shot ? { shot } : {}), ...(note ? { note } : {}) };
}

function normOff(o: IntentOffSystem): IntentOffSystem {
  const note = o.note?.trim();
  const value = o.value.trim().replace(/\s+/g, " ");
  return note ? { token: o.token.trim(), value, note } : { token: o.token.trim(), value };
}

/** `A  summary   # note`: the take, and the column its `#` is at (-1 without a note). */
function parseTakeLine(line: string): { take: IntentTake; hashAt: number } | undefined {
  const m = /^(\s*)([A-Z])(?:\s+(.*))?$/.exec(line.trimEnd());
  if (!m) return undefined;
  const [, indent = "", letter = "", rest = ""] = m;
  const restAt = line.indexOf(rest, indent.length + 1);
  const k = rest.search(LONE_HASH);
  if (k < 0) return { take: normTake({ letter, summary: rest }), hashAt: -1 };
  const hash = rest.indexOf("#", k);
  return { take: normTake({ letter, summary: rest.slice(0, hash), note: rest.slice(hash + 1) }), hashAt: restAt + hash };
}

function takeLine(t: IntentTake, col: number): string {
  const head = t.summary ? `${t.letter}  ${t.summary}` : t.letter;
  const base = t.shot ? `${head}  [shot](${t.shot})` : head;
  return t.note ? `${base}${" ".repeat(Math.max(2, col - base.length))}# ${t.note}` : base;
}

/** `--token: value  note`: the value runs to the first run of two or more spaces. */
function parseOffLine(line: string): IntentOffSystem | undefined {
  const m = /^\s*([^\s:]+):\s*(\S.*?)(?:\s{2,}(\S.*?))?\s*$/.exec(line);
  return m ? normOff({ token: m[1] ?? "", value: m[2] ?? "", note: m[3] }) : undefined;
}

const offLine = (o: IntentOffSystem): string => `${o.token}: ${o.value}${o.note ? `  ${o.note}` : ""}`;

function normVote(v: IntentVote): IntentVote {
  const who = v.who?.trim().replace(/\s+/g, " ");
  const reason = v.reason?.trim();
  return { letter: v.letter, ...(who ? { who } : {}), ...(reason ? { reason } : {}) };
}

/** `B  Maya  # scans fastest`: the take voted for, who, and the reason after a lone `#`. */
function parseVoteLine(line: string): IntentVote | undefined {
  const m = /^\s*([A-Z])(?:\s+(.*))?$/.exec(line.trimEnd());
  if (!m) return undefined;
  const rest = m[2] ?? "";
  const k = rest.search(LONE_HASH);
  if (k < 0) return normVote({ letter: m[1] ?? "", who: rest });
  const hash = rest.indexOf("#", k);
  return normVote({ letter: m[1] ?? "", who: rest.slice(0, hash), reason: rest.slice(hash + 1) });
}

function voteLine(v: IntentVote): string {
  const head = v.who ? `${v.letter}  ${v.who}` : v.letter;
  return v.reason ? `${head}  # ${v.reason}` : head;
}

/** The items of a Takes or Off-system section, the first one of each letter or token. */
function readItems<T>(content: readonly string[], parse: (line: string) => T | undefined, id: (t: T) => string): T[] {
  const seen = new Set<string>();
  const items: T[] = [];
  for (const l of content) {
    const t = parse(bare(l));
    if (t === undefined || seen.has(id(t))) continue;
    seen.add(id(t));
    items.push(t);
  }
  return items;
}

function parseAsked(content: readonly string[]): string | undefined {
  const ls = content.map(bare);
  while (ls.length && !ls[0]?.trim()) ls.shift();
  let text = ls.join("\n");
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    // `"…"`, the lines after the first set in by one space under the quote mark.
    const inner = text.slice(1, -1).split("\n");
    if (inner.slice(1).every((l) => l === "" || l.startsWith(" "))) for (let i = 1; i < inner.length; i++) inner[i] = inner[i]?.slice(1) ?? "";
    text = inner.join("\n");
  }
  return text || undefined;
}

function askedText(asked: string): string {
  return `"${asked
    .split(/\r?\n/)
    .map((l, i) => (i === 0 || l === "" ? l : ` ${l}`))
    .join("\n")}"\n`;
}

type SectionValue = string | IntentTake[] | IntentOffSystem[] | IntentVote[] | undefined;

function readSection(key: SectionKey, text: string): SectionValue {
  const { content } = sectionParts(text, key);
  if (key === "asked") return parseAsked(content);
  if (key === "takes")
    return readItems(
      content,
      (l) => parseTakeLine(l)?.take,
      (t) => t.letter,
    );
  if (key === "votes") return content.map((l) => parseVoteLine(bare(l))).filter((v): v is IntentVote => v !== undefined);
  return readItems(content, parseOffLine, (o) => o.token);
}

function wantSection(r: IntentRecord, key: SectionKey): SectionValue {
  if (key === "asked") return r.asked || undefined;
  if (key === "takes") return (r.takes ?? []).map(normTake);
  if (key === "votes") return (r.votes ?? []).map(normVote);
  return (r.offSystem ?? []).map(normOff);
}

/**
 * Rewrite one list section: an item line the record still has comes back as it was (or redrawn
 * when it changed), one it dropped goes, other lines stay, and new items follow the last item.
 * Undefined when nothing is left to write.
 */
function mergeList<T>(
  text: string | undefined,
  key: SectionKey,
  want: readonly T[],
  parse: (line: string) => T | undefined,
  id: (t: T) => string,
  draw: (t: T) => string,
): string | undefined {
  const { head, content, trail } = sectionParts(text, key);
  const byId = new Map(want.map((t) => [id(t), t]));
  const seen = new Set<string>();
  const out: string[] = [];
  let lastItem = -1;
  for (const l of content) {
    const t = parse(bare(l));
    if (t === undefined || seen.has(id(t))) {
      out.push(l);
      continue;
    }
    seen.add(id(t));
    const w = byId.get(id(t));
    if (w === undefined) continue;
    out.push(same(t, w) ? l : draw(w) + (eolOf(l) || "\n"));
    lastItem = out.length - 1;
  }
  const added = want.filter((t) => !seen.has(id(t))).map((t) => `${draw(t)}\n`);
  out.splice(lastItem >= 0 ? lastItem + 1 : out.length, 0, ...added);
  if (!out.some((l) => !blank(l))) return undefined;
  return cat([head, ...out, ...trail]);
}

function formatSection(key: SectionKey, text: string | undefined, r: IntentRecord): string | undefined {
  const want = wantSection(r, key);
  if (key === "asked") {
    if (want === undefined) return undefined;
    const { head, trail } = sectionParts(text, key);
    return cat([head, askedText(want as string), ...trail]);
  }
  if (key === "takes") {
    const takes = want as IntentTake[];
    const width = (t: IntentTake): number => takeLine({ letter: t.letter, summary: t.summary, ...(t.shot ? { shot: t.shot } : {}) }, 0).length;
    const byLetter = new Map(takes.map((t) => [t.letter, t]));
    // The lines mergeList keeps as they are (the first line of each letter the record still has
    // unchanged) and the takes it redraws (changed or new), so the column is worked out from both.
    const seen = new Set<string>();
    const kept: number[] = [];
    const any: number[] = [];
    const drawn = new Set(takes.map((t) => t.letter));
    for (const l of sectionParts(text, key).content.map(bare)) {
      const p = parseTakeLine(l);
      if (!p || seen.has(p.take.letter)) continue;
      seen.add(p.take.letter);
      const w = byLetter.get(p.take.letter);
      if (w && same(p.take, w)) {
        drawn.delete(w.letter);
        if (p.hashAt >= 0) kept.push(p.hashAt);
      }
      if (p.hashAt >= 0) any.push(p.hashAt);
    }
    // New and changed notes share one column: the column of the notes already in the file when
    // they fit it, else wider, past the longest redrawn line (a shot link makes a line longer).
    // Untouched lines keep their spacing. A fresh section lines every note up past the longest line.
    const fit = Math.max(0, ...takes.filter((t) => drawn.has(t.letter) && t.note).map(width)) + 2;
    const there = kept[0] ?? any[0];
    const col = there !== undefined ? Math.max(there, fit) : Math.max(0, ...takes.map(width)) + 2;
    return mergeList(
      text,
      key,
      takes,
      (l) => parseTakeLine(l)?.take,
      (t) => t.letter,
      (t) => takeLine(t, col),
    );
  }
  if (key === "votes") return formatVotes(text, want as IntentVote[]);
  return mergeList(text, key, want as IntentOffSystem[], parseOffLine, (o) => o.token, offLine);
}

/**
 * `## Votes`: one line per vote, in order (one voter may vote twice). A vote line still matching the record's vote at
 * its place comes back as it was; a changed one is redrawn, extra ones go, new ones follow the last. Other lines stay.
 */
function formatVotes(text: string | undefined, want: readonly IntentVote[]): string | undefined {
  const { head, content, trail } = sectionParts(text, "votes");
  const out: string[] = [];
  let n = 0;
  let lastItem = -1;
  for (const l of content) {
    const v = parseVoteLine(bare(l));
    if (v === undefined) {
      out.push(l);
      continue;
    }
    const w = want[n];
    if (w === undefined) continue;
    out.push(same(v, w) ? l : voteLine(w) + (eolOf(l) || "\n"));
    lastItem = out.length - 1;
    n++;
  }
  out.splice(lastItem >= 0 ? lastItem + 1 : out.length, 0, ...want.slice(n).map((v) => `${voteLine(v)}\n`));
  if (!out.some((l) => !blank(l))) return undefined;
  return cat([head, ...out, ...trail]);
}

function formatSections(r: IntentRecord, sections: readonly Part[]): string[] {
  const out: Array<{ text: string; known?: string }> = [];
  const present = new Set<SectionKey>();
  for (const s of sections) {
    if (!isSectionKey(s.key) || present.has(s.key)) {
      out.push({ text: s.text });
      continue;
    }
    const key = s.key;
    present.add(key);
    const text = same(readSection(key, s.text), wantSection(r, key)) ? s.text : formatSection(key, s.text, r);
    if (text !== undefined) out.push({ text, known: key });
  }
  for (const key of SECTIONS) {
    if (present.has(key)) continue;
    const text = formatSection(key, undefined, r);
    if (text !== undefined) insertKnown(out, key, text, SECTIONS);
  }
  return out.map((e) => e.text);
}

// ---------------------------------------------------------------------------------------------

/**
 * Parse an `intent.md`. Never throws: a missing key or section is empty, a `status:` inspa does
 * not know is left out of the record (and kept in the file), and the first of two same keys,
 * sections, letters or tokens wins.
 */
export function parseIntent(text: string): IntentRecord {
  const { fm, sections } = split(text);
  const fmText = (key: FmKey) => fm?.entries.find((e) => e.key === key)?.text;
  const fmValue = (key: FmKey) => {
    const t = fmText(key);
    return t === undefined ? undefined : readFm(key, t);
  };
  const section = (key: SectionKey) => {
    const t = sections.find((s) => s.key === key)?.text;
    return t === undefined ? undefined : readSection(key, t);
  };
  const status = fmValue("status") as IntentStatus | undefined;
  const by = fmValue("by") as string | undefined;
  const criteria = fmValue("criteria") as string[] | undefined;
  const pickedAt = fmValue("picked-at") as string | undefined;
  const stepText = fmValue("picked-step") as string | undefined;
  const pickedStep = stepText === undefined ? undefined : Number(stepText);
  const pickedSession = fmValue("picked-session") as string | undefined;
  const asked = section("asked") as string | undefined;
  const votes = section("votes") as IntentVote[] | undefined;
  return {
    draft: (fmValue("draft") as string | undefined) ?? "",
    ...(status ? { status } : {}),
    ...(by ? { by } : {}),
    references: (fmValue("references") as string[] | undefined) ?? [],
    ...(criteria ? { criteria } : {}),
    ...(pickedAt ? { pickedAt } : {}),
    ...(pickedStep !== undefined ? { pickedStep } : {}),
    ...(pickedSession ? { pickedSession } : {}),
    ...(asked ? { asked } : {}),
    takes: (section("takes") as IntentTake[] | undefined) ?? [],
    ...(votes?.length ? { votes } : {}),
    offSystem: (section("off-system") as IntentOffSystem[] | undefined) ?? [],
    source: text,
  };
}

/**
 * The `intent.md` text for a record. With a `source` (a parsed record), everything the record did
 * not change is written back byte for byte; new keys and sections go where the format puts them.
 */
export function formatIntent(record: IntentRecord): string {
  const { fm, sections } = split(record.source ?? "");
  return cat([formatFrontMatter(record, fm), ...formatSections(record, sections)]);
}
