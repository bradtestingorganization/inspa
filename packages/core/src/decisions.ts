/**
 * Decision memory (#657, master doc › Canvas screens › E15 › PN-10 Decisions and RN-13 Option criteria; Designer
 * panel › P0-11; Decisions › "Losing options"; Terms › Decision). No pick is ever lost: every pick between options,
 * with its losers, criteria, metrics, reasons and votes, is gathered here into one index from the intent records
 * that already hold the facts:
 *
 * - a draft's pick: `inspa/drafts/<name>/intent.md` with `status: picked <letter>` (`pickTake`, #138), or, once the
 *   draft is promoted or handed off (`proposal`, `handed-off`, #564), the take noted `picked`. Its losers are
 *   the draft's other takes, kept in the draft folder;
 * - a flow-level pick (×3 over a screen, #232/#594): the pick's record at `_picks/<name>/intent.md` on each session's
 *   explore ref, and its losers, the explore drafts there whose `rejected.pick` is that name, with the vote's reasons
 *   and the check pass's metrics.
 *
 * Reading only: nothing is written, so `git status` is the same before and after. The index is plain data
 * (`@inspa/protocol`'s `Decision`), its strings fit for any file (a loser lives in a "draft" or an "explore draft",
 * never a ref). {@link searchDecisions} finds a pick by any word of what was asked, the reasons, the votes' reasons or
 * the criteria, case- and accent-insensitive, newest first.
 *
 * Incremental: the drafts' records are re-read only when an `intent.md` changed (its size and mtime), and a
 * session's explore ref only when its tip moved.
 */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ExploreDraftRecordSchema, type Decision, type DecisionLoser, type DecisionVote, type ExploreDraftRecord } from "@inspa/protocol";
import { DRAFT_INTENT_FILE, DRAFTS_PATH, isDraftName } from "./design-workspace.js";
import { parseIntent, pickedTake, PICKED_MIX, type IntentRecord, type IntentTake } from "./draft-intent.js";
import { EXPLORE_PICK_TRAIL_FILE, EXPLORE_PICKS_DIR, EXPLORE_RECORD_FILE, EXPLORE_REF_PREFIX, EXPLORE_THROWN_DIR } from "./explore-drafts.js";

export type { Decision } from "@inspa/protocol";

export interface ListDecisionsOptions {
  /** Only this session's flow-level picks; drafts' picks are listed either way. Every session when left out. */
  session?: string;
}

export interface DecisionQuery {
  /** Words to find, all of them, in what was asked, the reasons, the votes' reasons, the criteria or the takes. */
  q?: string;
  /** Only picks about this screen (a route, or a screen draft's name). */
  screen?: string;
  /** Only picks about this component. */
  component?: string;
}

// ---- reading the records ------------------------------------------------------------------------

/** `Maya, with Claude Code` → person and agent; `Claude Code` alone is a person as written. */
function whoOf(by: string | undefined): Decision["who"] {
  if (!by) return {};
  const m = /^(.*?),\s*with\s+(.+)$/i.exec(by.trim());
  if (!m) return { by, person: by.trim() };
  return { by, ...(m[1]?.trim() ? { person: m[1].trim() } : {}), agent: m[2]!.trim() };
}

/**
 * `picked, 3 votes to 1` → `3 votes to 1`; `picked: header from A, table from B, calmer` keeps all after the colon,
 * less the explore draft a mixed take links to (`· explore/onboarding-a`, #1073).
 */
function pickWhy(note: string | undefined): string | undefined {
  const n = (note ?? "").trim().replace(/\s*·\s*(?:explore\/[a-z0-9-]+|no changes to keep)\s*$/i, "");
  const m = /^picked\s*[,:]\s*(.+)$/i.exec(n);
  return m?.[1]?.trim() || undefined;
}

/** A loser's reasons from its take note: `rejected: too busy; weak on phone · explore/onboarding-a` → both reasons. */
function noteReasons(note: string | undefined): string[] {
  let n = (note ?? "").trim();
  n = n.replace(/\s*·\s*(?:explore\/[a-z0-9-]+|no changes to keep)\s*$/i, "").trim();
  // `rejected; brought back` (DX-9, no reasons given) reads as `brought back`, as `rejected: too busy` reads as `too busy`.
  const m = /^rejected\s*(?:[:;]\s*(.*))?$/i.exec(n);
  const text = m ? (m[1] ?? "") : n;
  return text
    .split(/\s*;\s*/)
    .map((r) => r.replace(/^"(.*)"$/, "$1").trim())
    .filter(Boolean);
}

/** The explore draft a pick's take line points at (`· explore/onboarding-a`). */
const noteExploreId = (note: string | undefined): string | undefined => /·\s*explore\/([a-z0-9-]+)\s*$/i.exec(note ?? "")?.[1];

const isPickNote = (t: IntentTake): boolean => /^picked\b/i.test(t.note ?? "");

/** Rungs above a pick (#564): promoting moves `picked B` on to `proposal`, a hand-off to `handed-off`; the take notes keep the pick. */
const PAST_PICK = new Set(["proposal", "handed-off"]);

function chosenOf(r: IntentRecord): { chosen: Decision["chosen"]; mixed?: Decision["mixed"] } | undefined {
  const used = r.takes.filter(isPickNote);
  const pastPick = PAST_PICK.has(r.status ?? "");
  const letter = pickedTake(r) ?? (pastPick && used.length === 1 ? used[0]!.letter : undefined);
  if (letter) {
    const t = r.takes.find((x) => x.letter === letter);
    const why = pickWhy(t?.note);
    return { chosen: { letter, summary: t?.summary ?? "", ...(why ? { why } : {}) } };
  }
  if (r.status !== PICKED_MIX && !(pastPick && used.length > 1)) return undefined;
  const why = pickWhy(used[0]?.note);
  return {
    chosen: { letter: "mix", summary: used.map((t) => t.summary).join(" + "), ...(why ? { why } : {}) },
    mixed: used.map((t) => ({ letter: t.letter, summary: t.summary })),
  };
}

const votesOf = (r: IntentRecord): DecisionVote[] =>
  (r.votes ?? []).map((v) => ({ letter: v.letter, ...(v.who ? { who: v.who } : {}), ...(v.reason ? { reason: v.reason } : {}) }));

/** The component a proposal draft is for: its `<Name>.json` sidecar (a capitalised name beside the component). */
function draftComponent(dir: string): string | undefined {
  try {
    for (const f of readdirSync(dir)) {
      const m = /^([A-Z][A-Za-z0-9]*)\.json$/.exec(f);
      if (m) return m[1];
    }
  } catch {
    // no folder: no component
  }
  return undefined;
}

/** The History step a pick made, and the design it is in, when the record says (`picked-step`, `picked-session`). */
const stepLink = (r: IntentRecord): Pick<Decision["links"], "step" | "session"> =>
  r.pickedStep === undefined ? {} : { step: r.pickedStep, ...(r.pickedSession ? { session: r.pickedSession } : {}) };

function draftDecision(root: string, name: string, r: IntentRecord, mtime: Date): Decision | undefined {
  const pick = chosenOf(r);
  if (!pick) return undefined;
  const used = new Set(pick.mixed ? pick.mixed.map((t) => t.letter) : [pick.chosen.letter]);
  const losers: DecisionLoser[] = r.takes
    .filter((t) => !used.has(t.letter))
    .map((t) => ({ letter: t.letter, summary: t.summary, reasons: noteReasons(t.note), lives: { kind: "draft", draft: name, letter: t.letter } }));
  const component = draftComponent(path.join(root, DRAFTS_PATH, name));
  return {
    id: `draft:${name}`,
    kind: "draft",
    name,
    when: r.pickedAt ?? mtime.toISOString(),
    who: whoOf(r.by),
    about: component ? { component } : { screen: name },
    ...(r.asked ? { asked: r.asked } : {}),
    ...pick,
    losers,
    criteria: r.criteria ?? [],
    votes: votesOf(r),
    links: { draft: name, ...stepLink(r) },
  };
}

function flowDecision(
  session: string,
  name: string,
  r: IntentRecord,
  losersOf: readonly ExploreDraftRecord[],
  thrown: readonly ExploreDraftRecord[] = [],
  broughtBack: ReadonlyMap<string, string> = new Map(),
): Decision | undefined {
  const pick = chosenOf(r);
  if (!pick) return undefined;
  const used = new Set(pick.mixed ? pick.mixed.map((t) => t.letter) : [pick.chosen.letter]);
  // A loser thrown away (DX-6) left a copy of its record beside the pick: its reasons and metrics are still the pick's.
  const gone = new Set(thrown.map((x) => x.id));
  const all = [...losersOf, ...thrown.filter((x) => !losersOf.some((l) => l.id === x.id))];
  const byId = new Map(all.map((x) => [x.id, x]));
  const byOption = new Map(all.filter((x) => x.rejected?.option).map((x) => [x.rejected!.option!, x]));
  const losers: DecisionLoser[] = [];
  for (const t of r.takes) {
    if (used.has(t.letter)) continue;
    const id = noteExploreId(t.note);
    const rec = (id ? byId.get(id) : undefined) ?? byOption.get(t.letter);
    const reasons = rec?.rejected?.reasons?.length ? rec.rejected.reasons : noteReasons(t.note);
    // Made real since: it is a draft now (`inspa/drafts/<id>/`); not kept at all: no files to open.
    // DX-9: a loser brought back is a candidate again, still an explore draft; its reasons stay, ending "brought back".
    const back = rec || id ? undefined : broughtBack.get(t.letter);
    const lives: DecisionLoser["lives"] | undefined = rec
      ? gone.has(rec.id) && !losersOf.some((l) => l.id === rec.id)
        ? { kind: "thrown-away", id: rec.id, session }
        : { kind: "explore-draft", id: rec.id, session }
      : id
        ? { kind: "draft", draft: id, letter: t.letter }
        : back
          ? { kind: "explore-draft", id: back, session }
          : undefined;
    if (!lives) continue;
    losers.push({ letter: t.letter, summary: t.summary, reasons, lives, ...(rec?.rejected?.metrics ? { metrics: rec.rejected.metrics } : {}) });
  }
  const screen = all.find((x) => x.parent?.route)?.parent?.route;
  const criteria = r.criteria?.length ? r.criteria : (all.find((x) => x.rejected?.criteria?.length)?.rejected?.criteria ?? []);
  const when =
    r.pickedAt ??
    all
      .map((x) => x.createdAt)
      .sort()
      .pop();
  return {
    id: `pick:${session}:${name}`,
    kind: "flow",
    name,
    ...(when ? { when } : {}),
    who: whoOf(r.by),
    about: screen ? { screen } : {},
    ...(r.asked ? { asked: r.asked } : {}),
    ...pick,
    losers,
    criteria,
    votes: votesOf(r),
    links: r.pickedStep === undefined ? {} : { step: r.pickedStep, session: r.pickedSession ?? session },
  };
}

// ---- git, read only -----------------------------------------------------------------------------

function git(cwd: string, args: string[], input?: string): Promise<{ code: number; out: Buffer }> {
  return new Promise((resolve) => {
    const p = spawn("git", args, { cwd, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    p.stdout!.on("data", (c: Buffer) => chunks.push(c));
    p.on("error", () => resolve({ code: -1, out: Buffer.alloc(0) }));
    p.on("close", (code) => resolve({ code: code ?? -1, out: Buffer.concat(chunks) }));
    if (input !== undefined) {
      // A git that exits early (a bad object) closes its input: that is its answer, not an error.
      p.stdin!.on("error", () => undefined);
      p.stdin!.end(input);
    }
  });
}

/** Every blob in `shas`, read in one `git cat-file --batch`. */
async function blobs(top: string, shas: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!shas.length) return out;
  const r = await git(top, ["cat-file", "--batch"], `${shas.join("\n")}\n`);
  if (r.code !== 0) return out;
  let at = 0;
  const buf = r.out;
  for (const sha of shas) {
    const nl = buf.indexOf(10, at);
    if (nl < 0) break;
    const head = buf.subarray(at, nl).toString("utf8").split(" ");
    at = nl + 1;
    if (head[1] === "missing") continue;
    const size = Number(head[2]);
    out.set(sha, buf.subarray(at, at + size).toString("utf8"));
    at += size + 1;
  }
  return out;
}

interface RefDecisions {
  tip: string;
  decisions: Decision[];
}

/** One session's flow-level picks, from its explore ref at `tip`. */
async function refDecisions(top: string, session: string, tip: string): Promise<Decision[]> {
  const ls = await git(top, ["ls-tree", "-r", "-z", tip]);
  if (ls.code !== 0) return [];
  const records: Array<{ id: string; sha: string }> = [];
  const picks: Array<{ name: string; sha: string }> = [];
  // An explore pick's trail (#1196): the winner's metrics at pick time, beside its intent record.
  const trails = new Map<string, string>();
  // The options thrown away since the pick (DX-6): `_picks/<name>/thrown/<id>.json`.
  const thrown: Array<{ pick: string; id: string; sha: string }> = [];
  for (const e of ls.out.toString("utf8").split("\0")) {
    const tab = e.indexOf("\t");
    if (tab < 0) continue;
    const sha = e.slice(0, tab).split(" ")[2] ?? "";
    const [a, b, c, ...rest] = e.slice(tab + 1).split("/");
    if (a === EXPLORE_PICKS_DIR && c === DRAFT_INTENT_FILE && !rest.length && b && isDraftName(b)) picks.push({ name: b, sha });
    else if (a === EXPLORE_PICKS_DIR && c === EXPLORE_PICK_TRAIL_FILE && !rest.length && b && isDraftName(b)) trails.set(b, sha);
    else if (b === EXPLORE_RECORD_FILE && c === undefined && a) records.push({ id: a, sha });
    else if (a === EXPLORE_PICKS_DIR && c === EXPLORE_THROWN_DIR && rest.length === 1 && b && isDraftName(b) && rest[0]!.endsWith(".json")) {
      const id = rest[0]!.slice(0, -".json".length);
      if (isDraftName(id)) thrown.push({ pick: b, id, sha });
    }
  }
  if (!picks.length) return [];
  const text = await blobs(top, [...picks.map((p) => p.sha), ...records.map((r) => r.sha), ...trails.values(), ...thrown.map((t) => t.sha)]);
  const loserOf = (r: { id: string; sha: string }): ExploreDraftRecord | undefined => {
    try {
      const rec = ExploreDraftRecordSchema.safeParse(JSON.parse(text.get(r.sha) ?? ""));
      return rec.success && rec.data.id === r.id && rec.data.rejected ? rec.data : undefined;
    } catch {
      return undefined; // a broken record is not a loser
    }
  };
  const losers = records.map(loserOf).filter((x): x is ExploreDraftRecord => !!x);
  const thrownLosers = thrown
    .map((t) => ({ pick: t.pick, rec: loserOf(t) }))
    .filter((x): x is { pick: string; rec: ExploreDraftRecord } => !!x.rec && x.rec.rejected?.pick === x.pick);
  const out: Decision[] = [];
  for (const p of picks) {
    const t = text.get(p.sha);
    if (t === undefined) continue;
    const d = flowDecision(
      session,
      p.name,
      parseIntent(t),
      losers.filter((x) => x.rejected?.pick === p.name),
      thrownLosers.filter((x) => x.pick === p.name).map((x) => x.rec),
      broughtBackOf(text.get(trails.get(p.name) ?? "")),
    );
    if (d) out.push(withWinnerMetrics(d, text.get(trails.get(p.name) ?? "")));
  }
  return out;
}

/** DX-9: the losers of an explore pick's trail (`pick.json`) that were brought back, option letter → explore draft id. */
function broughtBackOf(trail: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!trail) return out;
  try {
    const t = JSON.parse(trail) as { losers?: Array<{ id?: unknown; option?: unknown; broughtBack?: unknown }> };
    for (const l of t.losers ?? [])
      if (l.broughtBack === true && typeof l.id === "string" && typeof l.option === "string" && isDraftName(l.id)) out.set(l.option, l.id);
  } catch {
    /* a trail that doesn't parse has none */
  }
  return out;
}

/** The chosen option's metrics from an explore pick's trail (`pick.json`, #1196), when it kept them. */
function withWinnerMetrics(d: Decision, trail: string | undefined): Decision {
  if (!trail) return d;
  try {
    const t = JSON.parse(trail) as { option?: unknown; metrics?: Array<{ option?: unknown; onSystem?: unknown }> };
    const m = t.metrics?.find((x) => x.option === d.chosen.letter);
    if (!m || typeof m.onSystem !== "number") return d;
    return { ...d, chosen: { ...d.chosen, metrics: { onSystem: m.onSystem } } };
  } catch {
    return d;
  }
}

// ---- the index ----------------------------------------------------------------------------------

interface Cache {
  drafts: Map<string, { stamp: string; decision: Decision | undefined }>;
  refs: Map<string, RefDecisions>;
}
const caches = new Map<string, Cache>();

function draftDecisions(root: string, cache: Cache): Decision[] {
  const dir = path.join(root, DRAFTS_PATH);
  let names: string[];
  try {
    names = readdirSync(dir).filter(isDraftName);
  } catch {
    names = [];
  }
  const seen = new Set<string>();
  const out: Decision[] = [];
  for (const name of names) {
    const file = path.join(dir, name, DRAFT_INTENT_FILE);
    let st;
    try {
      st = statSync(file);
    } catch {
      continue;
    }
    seen.add(name);
    const stamp = `${st.size}:${st.mtimeMs}`;
    let hit = cache.drafts.get(name);
    if (!hit || hit.stamp !== stamp) {
      let decision: Decision | undefined;
      try {
        decision = draftDecision(root, name, parseIntent(readFileSync(file, "utf8")), st.mtime);
      } catch {
        decision = undefined;
      }
      hit = { stamp, decision };
      cache.drafts.set(name, hit);
    }
    if (hit.decision) out.push(hit.decision);
  }
  for (const k of [...cache.drafts.keys()]) if (!seen.has(k)) cache.drafts.delete(k);
  return out;
}

async function flowDecisions(root: string, cache: Cache, session: string | undefined): Promise<Decision[]> {
  const top = (await git(root, ["rev-parse", "--show-toplevel"])).out.toString("utf8").trim();
  if (!top) return [];
  const pattern = session ? `${EXPLORE_REF_PREFIX}${session}` : EXPLORE_REF_PREFIX;
  const refs = await git(top, ["for-each-ref", "--format=%(objectname) %(refname)", pattern]);
  if (refs.code !== 0) return [];
  const out: Decision[] = [];
  const seen = new Set<string>();
  for (const line of refs.out.toString("utf8").split("\n")) {
    const [tip, ref] = line.trim().split(" ");
    if (!tip || !ref?.startsWith(EXPLORE_REF_PREFIX)) continue;
    const s = ref.slice(EXPLORE_REF_PREFIX.length);
    if (session && s !== session) continue;
    seen.add(s);
    let hit = cache.refs.get(s);
    if (!hit || hit.tip !== tip) {
      hit = { tip, decisions: await refDecisions(top, s, tip) };
      cache.refs.set(s, hit);
    }
    out.push(...hit.decisions);
  }
  if (!session) for (const k of [...cache.refs.keys()]) if (!seen.has(k)) cache.refs.delete(k);
  return out;
}

/** Newest first; picks with no time last, then by id so the order is stable. */
function byRecency(a: Decision, b: Decision): number {
  const ta = a.when ? Date.parse(a.when) : -Infinity;
  const tb = b.when ? Date.parse(b.when) : -Infinity;
  return tb - ta || a.id.localeCompare(b.id);
}

/**
 * Every pick in the project, newest first: drafts' picks from `inspa/drafts/*\/intent.md` and flow-level picks from
 * the explore refs (`session` narrows those to one session). Reads only. Repeated calls re-read only what changed.
 */
export async function listDecisions(root: string, opts: ListDecisionsOptions = {}): Promise<Decision[]> {
  const key = path.resolve(root);
  let cache = caches.get(key);
  if (!cache) {
    cache = { drafts: new Map(), refs: new Map() };
    caches.set(key, cache);
  }
  const drafts = draftDecisions(key, cache);
  const flows = await flowDecisions(key, cache, opts.session);
  return [...drafts, ...flows].sort(byRecency);
}

// ---- search -------------------------------------------------------------------------------------

/** Lower case, accents dropped (`Café` → `cafe`), so a search matches the way people type. */
export function foldText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

const words = (q: string): string[] =>
  foldText(q)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Every text a search looks in: what was asked, the takes, the reasons, the votes' reasons and the criteria. */
function haystack(d: Decision): string {
  return foldText(
    [
      d.name,
      d.asked ?? "",
      d.chosen.summary,
      d.chosen.why ?? "",
      ...(d.mixed ?? []).map((t) => t.summary),
      ...d.losers.flatMap((l) => [l.summary, ...l.reasons]),
      ...d.votes.flatMap((v) => [v.reason ?? "", v.who ?? ""]),
      ...d.criteria,
      d.who.by ?? "",
      d.about.screen ?? "",
      d.about.component ?? "",
    ].join("\n"),
  );
}

const same = (a: string | undefined, b: string): boolean => a !== undefined && foldText(a) === foldText(b);

/**
 * The picks that match: every word of `q` (prefixes count: "scan" finds "scannability") in the texts above, about
 * `screen` and `component` when given, newest first.
 */
export function searchDecisions(index: readonly Decision[], query: DecisionQuery = {}): Decision[] {
  const want = words(query.q ?? "");
  return index
    .filter((d) => {
      if (query.screen && !same(d.about.screen, query.screen)) return false;
      if (query.component && !same(d.about.component, query.component)) return false;
      if (!want.length) return true;
      const have = words(haystack(d));
      return want.every((w) => have.some((h) => h.startsWith(w)));
    })
    .sort(byRecency);
}
