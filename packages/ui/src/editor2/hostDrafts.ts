/**
 * Drafts on the new editor's canvas, host side (#838, #315, #446; master doc › MODE-Drafts, PF-Explore): a screen draft
 * asked for ×3 becomes its takes as sibling frames (Take A, B, C, each with Pick), and the design's explore drafts
 * (`GET /api/explore-drafts`) join the canvas as frames with the Explore badge. Pure shaping is `modes/draftFrames.ts`;
 * this adds the layout and the three calls: pick a take, make an explore draft real, and the reads.
 *
 * Retired from classic, and why: the Scratch layer's own item kinds and the Home depth switch (depth follows the file,
 * SY-3), the screen-group "Section draft" and Make it real as a hand-off button (it is a frame menu row now, and means
 * promoting a draft into the repo only).
 */
import {
  type DocStore,
  type EarlierExploration,
  type ExploreOrigin,
  type Frame,
  type FrameCommands,
  type FrameFacts,
  type FramesStore,
  setEarlierExplorations,
  setExplorePiles,
  sketchDraftName,
  type SketchDraftMark,
  type SessionStore,
  type SketchPage,
  type Step,
  toast,
} from "@inspa/editor";
import { useCallback, useEffect, useRef, useState } from "react";
import type { InspaApi } from "../api.js";
import type { ExploreDraftRecord } from "@inspa/protocol";
import type { ProposalInfo } from "../api/proposals.js";
import type { PrototypeInfo } from "../api/prototypes.js";
import { addBlankDraft, blankDraftsOf, removeDraft, withBlankDrafts, type BlankDraft } from "../blankDraftModel.js";
import { newId, type Screen, type WorkspaceDoc } from "../canvasModel.js";
import { takeRoute } from "../CanvasProposals.js";
import { docOf } from "./EditorHost.js";
import { exploreDraftFrame, shownDraftFrames } from "../modes/draftFrames.js";
import { draftFilterView, useDraftFilter, type DraftFilter } from "../modes/draftFilter.js";
import { exploreApi, type SessionExploreDraft } from "../modes/explore-api.js";
import { factsOf, withBoxes } from "./hostFrames.js";
import { askAgentForPage, ownPage, srcFile } from "./hostComposer.js";
import { prototypeSlugOf } from "../PrototypeLink.js";
import { makeScreenPage, proposedScreenRoute, routeLabel, type MadePage } from "../modes/screenPages.js";

/** SR-6's no-router run lives with Make it a page's in hostComposer; still reachable from here. */
export { askAgentForPage };

/** The hidden dev route prototypes (one-take screen drafts) are served at (core's `PROTO_ROUTE`). */
const PROTO_ROUTE = "/__inspa/proto";

/** The gap between sibling takes and below the screens, in canvas px. */
export const TAKE_GAP = 80;
const EXPLORE_W = 640;
const EXPLORE_H = 480;

export const proposalFrameId = (name: string) => `proposal:${name}`;
export const blankFrameId = (id: string) => `bd:${id}`;
export const takeId = (frameId: string, letter: string) => `${frameId}~take-${letter}`;
const takeOf = (id: string) => /^(.*)~take-([A-Z])$/.exec(id);

export interface DraftsDoc {
  frames: Frame[];
  facts: Record<string, FrameFacts>;
  /** Each screen frame's explore pile (DX-8): the frame ids of the options that lost a pick made on it. */
  piles: Record<string, string[]>;
}

const abs = (appUrl: string | null, route: string): string | null => {
  if (!appUrl) return null;
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return null;
  }
};

const blank = (kind: FrameFacts["kind"], file: string): FrameFacts => ({
  states: [],
  current: null,
  viewport: 0,
  theme: "system",
  status: { kind: "live" },
  kind,
  file,
});

/**
 * The frames with each screen draft that has more than one take swapped for its takes (side by side from the draft's
 * corner), and the explore drafts after them in a row under everything. `facts` is only what this adds.
 */
export function withDrafts(
  base: readonly Frame[],
  prototypes: readonly PrototypeInfo[],
  explore: readonly ExploreDraftRecord[],
  appUrl: string | null,
  exploreSrc: Readonly<Record<string, string | null>> = {},
  blanks: readonly BlankDraft[] = [],
  proposals: readonly ProposalInfo[] = [],
  /** Screens › Drafts is on: the options that lost a pick join the explore row, at 60% with their Rejected chip (RN-8). */
  showRejected = false,
  /** The frames' facts so far (the layout's: theme, data state): a one-take screen draft keeps them as a Draft frame. */
  known: Readonly<Record<string, FrameFacts>> = {},
  /** #1935: the drafts filter; `screens` leaves the explore drafts off the canvas (the camera stays put). */
  filter: DraftFilter = "all",
): DraftsDoc {
  const facts: Record<string, FrameFacts> = {};
  const frames: Frame[] = [];
  for (const f of base) {
    const slug = prototypeSlugOf(f.route);
    const proto = slug ? prototypes.find((p) => p.slug === slug) : undefined;
    const letters = (proto?.takes ?? []).filter((l) => /^[A-Z]$/.test(l));
    if (!proto || letters.length < 2) {
      frames.push(f);
      // A one-take screen draft (`inspa/drafts/<slug>/A.tsx`, served at /__inspa/proto/<slug>) is a Draft frame (FR-9):
      // its header shows the draft's file. An explore draft made real into Drafts lands as one (FR-19).
      if (proto)
        facts[f.id] = { ...blank("draft", proto.file), viewport: f.w, ...known[f.id], kind: "draft", file: proto.file, route: proposedRouteOf(f.id, f.name) };
      continue;
    }
    const picked = proto.picked && letters.includes(proto.picked) ? proto.picked : undefined;
    letters.forEach((letter, i) => {
      const id = takeId(f.id, letter);
      frames.push({
        ...f,
        id,
        name: `${f.name} · ${letter}`,
        route: proto.file,
        x: f.x + i * (f.w + TAKE_GAP),
        src: abs(appUrl, takeRoute(proto.slug, letter)),
      });
      facts[id] = { ...blank("draft", proto.file), viewport: f.w, take: { slug: proto.slug, letter, picked: picked === letter, decided: !!picked } };
    });
  }
  // Blank-canvas drafts (#236): `bd:<id>` frames.
  for (const d of blanks) {
    const id = blankFrameId(d.id);
    frames.push({ id, name: d.draft, route: "", x: d.x, y: d.y, w: d.w, h: d.h, src: null, draft: true });
    facts[id] = {
      ...blank("draft", `inspa/drafts/${d.draft}/A.tsx`),
      viewport: d.w,
      route: proposedRouteOf(id, d.draft),
    };
  }
  // DX-8 (#1313): each screen's explore pile, the options that lost a pick made on it (read from the explore ref, so a
  // reload keeps it). Its chip sits on the screen's frame; unfolded, the pile lies beside the frame where there's room.
  const piles = explorePiles(frames, explore);
  const beside = showRejected ? pilePlaces(frames, piles) : new Map<string, { x: number; y: number }>();
  const bottom = frames.reduce((m, f) => Math.max(m, f.y + f.h), 0);
  const left = frames.reduce((m, f) => Math.min(m, f.x), 0);
  let x = left;
  for (const r of shownDraftFrames(explore.map((e) => exploreDraftFrame(e, { showDrafts: showRejected, src: exploreSrc[e.id] ?? null })))) {
    const id = r.id;
    if (draftFilterView(filter, { explore: true, draft: true }) === "hidden") continue;
    const place = beside.get(id);
    // The render's page is root-relative to the app (the harness), not to inspa: resolve it like the take frames do.
    frames.push({
      id,
      name: r.name,
      route: r.facts.file,
      x: place?.x ?? x,
      y: place?.y ?? bottom + TAKE_GAP + 32,
      w: EXPLORE_W,
      h: EXPLORE_H,
      src: r.src && abs(appUrl, r.src),
    });
    const rec = explore.find((e) => `explore:${e.id}` === id);
    const peers = rec && !rec.rejected ? explorePeers(rec, explore).map((e) => `explore:${e.id}`) : [];
    const set = rec ? exploreSetOf(explore, rec) : undefined;
    const origin = rec && !rec.rejected ? exploreOrigin(rec, base) : undefined;
    facts[id] = {
      ...blank("explore", r.facts.file),
      viewport: EXPLORE_W,
      ...(set ? { exploreSet: set } : {}),
      ...(r.badge?.take ? { exploreBadge: r.badge.label } : {}),
      ...(origin ? { origin } : {}),
      ...(r.rejected
        ? {
            pick: {
              rejected: true,
              ...(r.rejected.reasons.length ? { why: r.rejected.reasons.join("; ") } : {}),
              ...(r.rejected.metrics.length ? { metrics: r.rejected.metrics } : {}),
              peers: [],
            },
          }
        : peers.length
          ? { pick: { rejected: false, peers, ...(rec && broughtBack(rec, explore) ? { instead: true } : {}) } }
          : rec && broughtBack(rec, explore)
            ? // #1597: brought back from a ×3 pick, whose winner is in the files, not on the canvas: Pick it instead swaps the code.
              { pick: { rejected: false, peers: [], instead: true } }
            : {}),
    };
    if (!place) x += EXPLORE_W + TAKE_GAP;
  }
  // Agent proposals (Make component): each one's sheet of variants, in a row under the explore drafts.
  const under = frames.reduce((m, f) => Math.max(m, f.y + f.h), bottom) + TAKE_GAP + 32;
  proposals.forEach((p, i) => {
    const id = proposalFrameId(p.name);
    frames.push({
      id,
      name: p.name,
      route: p.proposalFile,
      x: left + i * (EXPLORE_W + TAKE_GAP),
      y: under,
      w: EXPLORE_W,
      h: EXPLORE_H,
      src: abs(appUrl, p.route),
    });
    facts[id] = { ...blank("draft", p.proposalFile), viewport: EXPLORE_W, proposal: { name: p.name } };
  });
  return { frames, facts, piles: Object.fromEntries([...piles].map(([id, pile]) => [id, pile.map((e) => `explore:${e.id}`)])) };
}

/**
 * Each screen frame's explore pile (DX-8, V3-08 "Explore pile"): the options that lost a pick made on that screen
 * (their `parent` route), oldest first, by frame id. Option frames, takes and drafts have none.
 */
export function explorePiles(frames: readonly Frame[], explore: readonly ExploreDraftRecord[]): Map<string, ExploreDraftRecord[]> {
  const piles = new Map<string, ExploreDraftRecord[]>();
  for (const e of explore) {
    const route = e.rejected ? e.parent?.route : undefined;
    if (!route) continue;
    const frame = frames.find((f) => f.route === route && !f.draft && !f.id.startsWith("option-") && !f.id.includes("~take-"));
    if (!frame) continue;
    piles.set(frame.id, [...(piles.get(frame.id) ?? []), e]);
  }
  return piles;
}

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where an unfolded pile lies (DX-8: "beside the frame"): in a row right of its frame, top-aligned, when that row
 * covers no other frame; otherwise nowhere here, and the pile joins the explore row under everything.
 */
export function pilePlaces(frames: readonly Frame[], piles: ReadonlyMap<string, readonly ExploreDraftRecord[]>): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  const taken = frames.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }));
  for (const [frameId, pile] of piles) {
    const f = frames.find((g) => g.id === frameId);
    if (!f) continue;
    const rects = pile.map((_, i) => ({ x: f.x + f.w + TAKE_GAP + i * (EXPLORE_W + TAKE_GAP), y: f.y, w: EXPLORE_W, h: EXPLORE_H }));
    if (rects.some((r) => taken.some((t) => overlaps(r, t)))) continue;
    taken.push(...rects);
    pile.forEach((e, i) => out.set(`explore:${e.id}`, { x: rects[i]!.x, y: rects[i]!.y }));
  }
  return out;
}

/** A ×3 take's set: `<stem>-<letter>` asked as `… (take <LETTER>)` (core `exploreFromPrompt`, the sketch-drafts route). */
function setOf(e: ExploreDraftRecord): string | null {
  const id = /^(.+)-([a-z])$/.exec(e.id);
  const asked = /\(take ([A-Z])\)$/.exec(e.intent.asked);
  return id && asked && id[2] === asked[1]!.toLowerCase() ? id[1]! : null;
}

/**
 * The explore drafts a Pick on `rec` decides between (FR-19, #1314): the other live takes of its own ×3 set (the same
 * stem and parent), so picking B of a sketch's set rejects A and C and never an older draft drawn on the same canvas.
 * A draft from no set keeps the drafts with its parent as its peers.
 */
export function explorePeers(rec: ExploreDraftRecord, explore: readonly ExploreDraftRecord[]): ExploreDraftRecord[] {
  const same = (e: ExploreDraftRecord) => e !== rec && !e.rejected && JSON.stringify(e.parent) === JSON.stringify(rec.parent);
  const set = setOf(rec);
  if (set) return explore.filter((e) => same(e) && setOf(e) === set);
  return explore.filter((e) => same(e) && setOf(e) === null);
}

/** Everything the canvas needs from the daemon for drafts. Each read fails to empty: no drafts is a normal project. */
export async function readDrafts(
  listPrototypes: (() => Promise<PrototypeInfo[]>) | undefined,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
  listProposals?: () => Promise<ProposalInfo[]>,
): Promise<{
  prototypes: PrototypeInfo[];
  /** The prototypes were read: an empty list then means there are none (not that the read failed). */
  listed: boolean;
  explore: ExploreDraftRecord[];
  exploreSrc: Record<string, string | null>;
  proposals: ProposalInfo[];
  /** DX-12: the explore sets of earlier sessions that are not on the canvas, newest session first. */
  earlier: EarlierExploration[];
}> {
  const api = exploreApi({ base: "", fetchImpl });
  let listed = false;
  const [prototypes, sessions] = await Promise.all([
    listPrototypes?.().then(
      (p) => ((listed = true), p),
      () => [],
    ) ?? [],
    // DX-12: every session's explore drafts; a daemon without `?sessions=all` answers the current session's only.
    api.listAllExploreDrafts().catch(() =>
      api.listExploreDrafts().then(
        (drafts) => ({ session: null, drafts }),
        () => ({ session: null, drafts: [] }),
      ),
    ),
  ]);
  const { current, brought, earlier } = splitExploreSessions(sessions, broughtBackSets());
  earlierSessionOf.clear();
  for (const d of brought) if (d.session) earlierSessionOf.set(d.id, d.session);
  const explore: ExploreDraftRecord[] = [...current, ...brought.map(({ session: _, ...rec }) => rec)];
  const exploreSrc: Record<string, string | null> = {};
  await Promise.all(
    explore.map(async (e) => {
      exploreSrc[e.id] = await api.exploreDraftPage(e.id, earlierSessionOf.get(e.id)).catch(() => null);
    }),
  );
  return { prototypes, listed, explore, exploreSrc, proposals: (await listProposals?.().catch(() => [])) ?? [], earlier };
}

/**
 * DX-12: the explore drafts brought back from an earlier session, by draft id → that session. Every route on one of
 * them carries `?session=`, so throw away, restore, pick and Make it real work on that session's own ref.
 */
const earlierSessionOf = new Map<string, string>();

/** The `?session=` an explore draft's routes take: empty for the current session's own drafts. */
export function exploreSessionQuery(id: string): string {
  const from = earlierSessionOf.get(id);
  return from ? `?${new URLSearchParams({ session: from })}` : "";
}

const BROUGHT_BACK_KEY = "inspa:explore-brought-back";
/** Brought back in this window, kept here too for when storage is off. */
const memoryBroughtBack = new Set<string>();

/** The earlier sets brought back onto the canvas (`<session>/<set>` keys), kept so a reload keeps them there. */
function broughtBackSets(): Set<string> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(BROUGHT_BACK_KEY) ?? "[]") as unknown;
    return new Set([...memoryBroughtBack, ...(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === "string") : [])]);
  } catch {
    return new Set(memoryBroughtBack);
  }
}

/** Bring an earlier session's explore set back onto the canvas (DX-12). Nothing on any ref changes. */
export function bringBackExploration(key: string, refresh: () => void): void {
  const keys = broughtBackSets();
  keys.add(key);
  try {
    window.localStorage.setItem(BROUGHT_BACK_KEY, JSON.stringify([...keys]));
  } catch {
    // no storage: it stays brought back until the next read
  }
  memoryBroughtBack.add(key);
  refresh();
  toast("Brought it back onto the canvas");
}

/**
 * DX-12: every session's explore drafts (`GET /api/explore-drafts?sessions=all`, the most recently changed session
 * first) split three ways: the current session's own (on the canvas as today), the earlier sets brought back onto the
 * canvas (`back` holds their `<session>/<set>` keys), and the earlier sets listed under Screens › Explore › Earlier
 * explorations, newest first. A brought-back draft whose id the current session also uses stays listed: the canvas
 * shows one frame per id.
 */
export function splitExploreSessions(
  all: { session: string | null; drafts: readonly SessionExploreDraft[] },
  back: ReadonlySet<string>,
): { current: ExploreDraftRecord[]; brought: SessionExploreDraft[]; earlier: EarlierExploration[] } {
  const current: ExploreDraftRecord[] = [];
  const bySession = new Map<string, SessionExploreDraft[]>();
  for (const d of all.drafts) {
    if (!d.session || d.session === all.session) {
      const { session: _, ...rec } = d;
      current.push(rec);
    } else bySession.set(d.session, [...(bySession.get(d.session) ?? []), d]);
  }
  const taken = new Set(current.map((d) => d.id));
  const brought: SessionExploreDraft[] = [];
  const earlier: EarlierExploration[] = [];
  for (const [session, drafts] of bySession) {
    const sets = new Map<string, SessionExploreDraft[]>();
    for (const d of drafts) {
      const name = exploreSetOf(drafts, d)?.name ?? d.id;
      sets.set(name, [...(sets.get(name) ?? []), d]);
    }
    const listed: EarlierExploration[] = [];
    for (const [name, set] of sets) {
      const key = `${session}/${name}`;
      if (back.has(key) && !set.some((d) => taken.has(d.id))) {
        for (const d of set) taken.add(d.id);
        brought.push(...set);
        continue;
      }
      const at =
        set
          .map((d) => d.createdAt)
          .sort()
          .at(-1) ?? "";
      listed.push({ key, name, count: set.length, at, ...(set[0]?.intent.asked ? { asked: set[0].intent.asked } : {}) });
    }
    earlier.push(...listed.sort((a, b) => b.at.localeCompare(a.at)));
  }
  return { current, brought, earlier };
}

/** The frames showing a screen draft (`/__inspa/proto/<slug>`) that is no longer in inspa/drafts/. */
export function goneDrafts(frames: readonly Frame[], prototypes: readonly PrototypeInfo[]): Frame[] {
  return frames.filter((f) => {
    const slug = prototypeSlugOf(f.route);
    return !!slug && !prototypes.some((p) => p.slug === slug);
  });
}

/**
 * SR-8: the screen an explore draft was made beside, for Make it real's "Replace <screen>". It can replace that page
 * only when the draft started from the screen's own page file (the intent reference the explore prompt writes,
 * `started from screen <route> (<file>, version <sha>)`); a links-only router or a placeholder screen has none, and
 * the menu says so in one sentence. The name is the screen's frame name on the canvas, else one made from its route.
 */
export function exploreOrigin(
  rec: { parent: ExploreDraftRecord["parent"]; intent: { references?: readonly string[] } },
  screens: readonly Pick<Frame, "route" | "name">[],
): ExploreOrigin | undefined {
  const route = rec.parent?.route;
  if (!route || route.startsWith(PROTO_ROUTE)) return undefined;
  const name = screens.find((f) => f.route === route)?.name || screenNameOf(route);
  const seeded = rec.intent.references?.some((r) => {
    const m = /^started from screen (\/\S*) \((.+), version [0-9a-f]{7,64}\)$/.exec(r);
    return !!m && m[1] === route && (!rec.parent?.file || m[2] === rec.parent.file);
  });
  return seeded
    ? { route, name, page: true }
    : { route, name, page: false, why: `${name} has no page of its own to replace, so this can only be a new screen` };
}

/** `/billing-overview` → `Billing overview`; `/` → `Home`. */
function screenNameOf(route: string): string {
  const last = route
    .split("/")
    .filter((s) => s && !s.startsWith(":"))
    .pop();
  if (!last) return "Home";
  const words = last.replace(/[-_]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : route;
}

async function post(path: string, body: unknown): Promise<unknown> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json().catch(() => null);
}

/** Where a made-real explore draft now lives (`POST …/make-real`'s `made`): its proto route in Drafts, or its page's route. */
export function madeRealRoute(reply: unknown): string | null {
  const made = (reply as { made?: { to?: string; name?: string; page?: { route?: string } } } | null)?.made;
  if (made?.to === "draft" && typeof made.name === "string" && made.name) return `${PROTO_ROUTE}/${made.name}`;
  if (made?.to === "route" && typeof made.page?.route === "string" && made.page.route.startsWith("/")) return made.page.route;
  return null;
}

/**
 * The layout with a screen for a made-real explore draft at the explore frame's place, so it stays where it was on the
 * canvas (FR-19). The same layout when a screen already shows that route.
 */
export function withMadeReal(ws: WorkspaceDoc, route: string, at: Pick<Frame, "x" | "y" | "w" | "h" | "name">): { ws: WorkspaceDoc; screen: Screen | null } {
  if (ws.screens.some((s) => s.route === route && !s.branch)) return { ws, screen: null };
  const screen: Screen = { id: newId(ws.screens), route, viewport: "custom", x: at.x, y: at.y, w: at.w, h: at.h, ...(at.name ? { label: at.name } : {}) };
  return { ws: { ...ws, screens: [...ws.screens, screen] }, screen };
}

/** What Make it real needs to put the result on the canvas: the doc store (the explore frame's place) and the app's URL. */
export interface MadeRealPlace {
  doc: DocStore;
  appUrl: () => Promise<string | null>;
}

/** A refusal from the explore-drafts route: its plain sentence (no git words, SY-3) and its reason. */
class Refused extends Error {
  constructor(
    message: string,
    readonly reason: string | undefined,
  ) {
    super(message);
  }
}

/** Calls the explore-drafts route and reads its answer; a refusal throws its own sentence. */
async function call(method: "POST" | "DELETE", path: string, body?: unknown): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    // Every write says it is JSON, a DELETE too: the daemon answers 415 to one that doesn't.
    res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new Refused("inspa isn't answering", undefined);
  }
  const answer = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || answer.ok === false)
    throw new Refused(
      typeof answer.error === "string" && answer.error ? answer.error : "That didn't work",
      typeof answer.reason === "string" ? answer.reason : undefined,
    );
  return answer;
}

const EXPLORE_PATH = "/api/explore-drafts";
// DX-12: a draft brought back from an earlier session works on that session's own ref (`?session=`).
const explorePath = (id: string, action?: string) => `${EXPLORE_PATH}/${encodeURIComponent(id)}${action ? `/${action}` : ""}${exploreSessionQuery(id)}`;
const sentence = (e: unknown) => (e instanceof Error && e.message ? e.message.replace(/\.$/, "") : "That didn't work");

/** How long a throw-away's Undo stays (DX-6: "a toast offers Undo for 10 s"). */
export const THROW_AWAY_UNDO_MS = 10_000;

/**
 * The explore set `rec` is in (DX-6), as the server's `?set=` reads it: the options of the pick it lost, else the
 * takes of its ask (`plans-a`, `plans-b` ... are set `plans`). Undefined when it is alone.
 */
export function exploreSetOf(all: readonly ExploreDraftRecord[], rec: ExploreDraftRecord): { name: string; size: number } | undefined {
  const name = rec.rejected?.pick ?? (/-[a-z]$/.test(rec.id) ? rec.id.slice(0, -2) : rec.id);
  const size = all.filter(
    (r) => r.id === name || (r.id.length === name.length + 2 && r.id.startsWith(`${name}-`) && /-[a-z]$/.test(r.id)) || r.rejected?.pick === name,
  ).length;
  return size > 1 ? { name, size } : undefined;
}

/** The toast after a throw-away: Undo for 10 s brings back exactly what went, in one change (`POST …/_restore`). */
function thrownToast(text: string, ids: readonly string[], refresh: () => void, from = ""): void {
  toast(text, {
    ms: THROW_AWAY_UNDO_MS,
    undo: () =>
      void call("POST", `${EXPLORE_PATH}/_restore${from}`, { ids }).then(
        () => {
          refresh();
          toast(ids.length === 1 ? `Brought back ${ids[0]}` : `Brought back ${ids.length} drafts`);
        },
        (e: unknown) => toast(`Couldn't bring them back: ${sentence(e)}`),
      ),
  });
}

/**
 * Throws an explore draft away (FR-19, DX-6: one change, undoable): DELETE takes it off the canvas, and the toast's
 * Undo (10 s) puts it back from the ref. Each says what happened in a toast; a refusal says why in its own words.
 */
export async function removeExploreDraft(id: string, refresh: () => void): Promise<void> {
  // Read before the throw-away: the refresh after it no longer lists the draft, so it would lose its session.
  const from = exploreSessionQuery(id);
  try {
    await call("DELETE", explorePath(id));
  } catch (e) {
    toast(`Couldn't throw away ${id}: ${sentence(e)}`);
    return;
  }
  refresh();
  thrownToast(`Threw away ${id}`, [id], refresh, from);
}

/**
 * Throws a whole explore set away (DX-6: the takes of one ask, or one pick's options), in one change: `DELETE
 * /api/explore-drafts?set=`. A pick's reasons stay in Decisions; the toast's Undo (10 s) brings every one back.
 */
export async function throwAwayExploreSet(set: string, refresh: () => void, member = set): Promise<void> {
  let ids: string[];
  // DX-12: a set brought back from an earlier session goes from that session's own ref (`member` is one of its drafts).
  const session = earlierSessionOf.get(member);
  try {
    const reply = await call("DELETE", `${EXPLORE_PATH}?${new URLSearchParams({ set, ...(session ? { session } : {}) })}`);
    ids = Array.isArray(reply.ids) ? (reply.ids as string[]) : [];
  } catch (e) {
    toast(`Couldn't throw away ${set}: ${sentence(e)}`);
    return;
  }
  refresh();
  thrownToast(`Threw away ${set}: ${ids.length} drafts`, ids, refresh, session ? `?${new URLSearchParams({ session })}` : "");
}

/**
 * Make it real on an explore draft (FR-19; PF-Explore: "moves a pick into inspa/drafts/ or onto a route"), wherever the
 * frame menu picked: into Drafts or onto a page, and the toast says where it landed. When it can't go onto a page (it
 * holds more than its takes, or the screen it started from has changed, or the page is taken), the toast says why and
 * offers to keep it as a draft in the project instead. Either landing is one step, so History's Undo takes it back out.
 * `land` puts the result on the canvas (where the explore frame was) before the refresh; a miss there leaves the
 * made-real draft as it is, so the toast still says where it landed.
 */
export async function makeExploreDraftReal(
  id: string,
  refresh: () => void,
  to: "route" | "draft" | "new" = "route",
  land?: (reply: unknown) => Promise<void>,
): Promise<void> {
  let reply: Record<string, unknown>;
  try {
    // SR-8: a new screen names its own route, so a draft made beside a screen doesn't go back onto it.
    reply = await call("POST", explorePath(id, "make-real"), to === "new" ? { to: "route", route: `/${id}` } : { to });
  } catch (e) {
    const offer = to !== "draft" && e instanceof Refused && (e.reason === "invalid-request" || e.reason === "taken");
    // The action says it, so the sentence doesn't need to: "...; make it real as a draft instead".
    const why = offer ? sentence(e).replace(/[;.]\s*make it real as a draft instead$/i, "") : sentence(e);
    toast(
      `Couldn't make ${id} real: ${why}`,
      offer ? { action: { label: "Keep as a draft", run: () => void makeExploreDraftReal(id, refresh, "draft", land) } } : undefined,
    );
    return;
  }
  await land?.(reply).catch(() => undefined);
  refresh();
  const { made } = reply as { made?: { name?: string; page?: { route?: string }; offToken?: MadeOffToken } };
  const where = made?.page?.route ? `Made ${id} real at ${made.page.route}` : `Made ${id} real as the draft ${made?.name ?? id}`;
  // Values left off-token are named, so the toast stays long enough to read them (as a throw-away's Undo does).
  toast(where + offTokenNote(made?.offToken), made?.offToken?.left?.length ? { ms: 10_000 } : undefined);
}

/** Make it real's off-token report (DX-10, `made.offToken`): values snapped onto a token, and the ones left as written. */
export type MadeOffToken = { snapped?: ReadonlyArray<{ value: string; token: string }>; left?: ReadonlyArray<{ value: string }> };

/** How many values the toast names before "and N more". */
const OFF_TOKEN_SHOWN = 3;

/**
 * What Make it real's toast adds about tokens (DX-10, master doc › PM-Specs-DX: "Make it real lands with 0 off-token
 * values"): how many values it snapped onto the project's tokens, and each value it could not snap (no token within
 * ΔE 2 / 2 px), so nothing off-token lands unsaid. Nothing when the draft was already on tokens.
 */
export function offTokenNote(off: MadeOffToken | undefined): string {
  const snapped = off?.snapped?.length ?? 0;
  const left = [...new Set((off?.left ?? []).map((v) => v.value))];
  const parts: string[] = [];
  if (snapped) parts.push(`${snapped} value${snapped === 1 ? "" : "s"} snapped to tokens`);
  if (left.length) {
    const shown = left.slice(0, OFF_TOKEN_SHOWN).join(", ");
    const more = left.length > OFF_TOKEN_SHOWN ? ` and ${left.length - OFF_TOKEN_SHOWN} more` : "";
    parts.push(`${left.length} off-token value${left.length === 1 ? "" : "s"} left: ${shown}${more}`);
  }
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

/**
 * Make this on a drawing (P0-12, #449, #1149; PF-Explore "Sketch to lo-fi draft"): `POST /api/sketch-drafts` makes one
 * lo-fi explore draft (`takes: 1`, Decisions › Defaults) from the marks, built from the project's components (the
 * starter kit when it has none), with no agent run. ×3 (`takes` 3, #1314; PF-Explore 02 Sketch "×3 when you ask") makes
 * three, kept as one explore set (`<name>-a`, `-b`, `-c`, each with Pick). Drawn over a screen it carries the screen's
 * route as its parent, so it sits beside it, and (×3) the screen's page file when route discovery knows it, so the takes start
 * from that screen's code (#775, #816). The canvas reloads and the toast names the draft; a refusal says why in the
 * route's own words and nothing changes. The drawing stays on the canvas: it is the reference (E16). Resolves true when
 * the draft was made.
 */
export async function makeSketchDraft(
  marks: readonly SketchDraftMark[],
  over: { name: string; route?: string; file?: string; state?: string },
  refresh: () => void,
  takes: 1 | 3 = 1,
): Promise<boolean> {
  const name = sketchDraftName(over.state ? `${over.name}-${over.state}` : over.name);
  const parent = over.route ? { parent: { route: over.route, ...(over.file ? { file: over.file } : {}), ...(over.state ? { state: over.state } : {}) } } : {};
  let reply: Record<string, unknown>;
  try {
    reply = await call("POST", "/api/sketch-drafts", { marks, name, takes, ...parent });
  } catch (e) {
    toast(sentence(e));
    return false;
  }
  refresh();
  const made = typeof reply.name === "string" ? reply.name : name;
  toast(takes === 3 ? `Made 3 lo-fi drafts to pick from, ${made}` : `Made a lo-fi draft, ${made}`);
  return true;
}

/**
 * The frame state a screen is pinned to, as a sketch over it names it (DX-11, #1539): the fixture state showing
 * (`empty`, `error`, `loading`, `request-error`, a fixtures file), or undefined for the live data. A pinned recipe
 * (FR-10, `pin-…`) is replayed clicks, not data, so it explores the default state.
 */
export function pinnedStateOf(facts: Pick<FrameFacts, "current" | "states"> | undefined): string | undefined {
  const id = facts?.current;
  if (!id || id.startsWith("pin-") || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) return undefined;
  const row = facts.states.find((s) => s.id === id);
  return row?.kind === "pinned" ? undefined : id;
}

/**
 * The screen's page file for ×3 (#1314 AC4, #1366): the one route discovery found for `route` (SR-1's `page`), else SR-3's
 * runtime fallback the composer uses for prompts (`ownPage`): of the files the frame draws (`page.srcs`, its
 * `inspa:page-srcs`), past the shell every live screen shares and the files that declare the routes, the one named for the
 * screen (`/invoices` → InvoicesPage.tsx). That is how a links-only router (discovery answers `router: "links"` with no
 * `page`) gets its page. Undefined when neither finds one: nothing is made up, and the takes start from a blank page.
 */
export async function pageFileOf(
  api: InspaApi | undefined,
  screen: { id: string; name: string; route: string },
  liveIds: readonly string[],
  page?: SketchPage,
): Promise<string | undefined> {
  const list = await api?.getRoutes?.().catch(() => undefined);
  const routes = list?.routes ?? [];
  const found = routes.find((r) => r.path === screen.route && r.page?.file)?.page?.file;
  if (found) return found;
  if (!page) return undefined;
  const own = ownPage(page.srcs, screen.id, liveIds, routes, { name: screen.name, route: screen.route });
  return own ? srcFile(own.src) : undefined;
}

/**
 * DX-9: `rec` is an option brought back after losing a pick, so its Pick is "Pick it instead": it is a take of a set
 * (`plans-b`) whose pick still has a loser, and that loser says another take won.
 */
export function broughtBack(rec: ExploreDraftRecord, explore: readonly ExploreDraftRecord[]): boolean {
  if (rec.rejected) return false;
  const m = /^(.+)-([a-z])$/.exec(rec.id);
  if (!m) return false;
  const won = explore.find((e) => e.rejected?.pick === m[1] && !!e.rejected?.won)?.rejected?.won;
  return !!won && won.toUpperCase() !== m[2]!.toUpperCase();
}

/** Says what a DX-9 step did, or why it couldn't, in a toast. */
async function exploreStep(path: string, done: (reply: { option?: string; instead?: string }) => string, refresh: () => void): Promise<boolean> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const body = (await res.json().catch(() => ({}))) as { option?: string; instead?: string; error?: string; reason?: string };
  if (res.status === 404 && body.reason === "not-found") return false;
  toast(res.ok ? done(body) : (body.error ?? "That didn't work"));
  refresh();
  return true;
}

/**
 * The frame commands drafts add: Pick on a take (`POST /api/prototypes/pick`, one session step that writes
 * `status: picked B` and keeps every take) and Make it real on an explore draft (`POST /api/explore-drafts/<id>/make-real`
 * into inspa/drafts/ or onto a page). Both reload the canvas through `refresh` after the daemon answers.
 */
export function draftCommands(
  facts: FramesStore,
  refresh: () => void,
  api?: InspaApi,
  prev?: FrameCommands,
  place?: MadeRealPlace,
): Pick<FrameCommands, "pickTake" | "pickExplore" | "bringBack" | "makeReal" | "proposeRoute" | "blank" | "remove" | "makeSketch" | "throwAwaySet"> {
  const blank = api?.getWorkspace && api.saveWorkspace ? blankCommands(api, refresh) : undefined;
  return {
    ...(blank ? { blank } : {}),
    makeSketch: async (marks, over, takes = 1, page) => {
      const f = over ? place?.doc.getState().frames.find((x) => x.id === over) : undefined;
      // A screen's route makes it the draft's parent; a drawing on a draft frame or the bare canvas has none.
      const isRoute = (id: string) => facts.getState().frames[id]?.kind === "route";
      const route = over && isRoute(over) ? f?.route : undefined;
      // ×3 seeds its takes from the screen's page (#1314 AC4): discovery's, else the one the screen draws (#1366). The
      // other live screens tell its own files from the shell. One take stays as it was (#1149).
      const live = () => (place?.doc.getState().frames ?? []).filter((x) => !x.draft && x.route && isRoute(x.id)).map((x) => x.id);
      const file = over && f && route && takes === 3 ? await pageFileOf(api, { id: over, name: f.name, route }, live(), page) : undefined;
      // DX-11 (#1539): a screen pinned to a state (empty, error, loading) explores that state, not its default.
      const state = route && over ? pinnedStateOf(facts.getState().frames[over]) : undefined;
      return makeSketchDraft(
        marks,
        { name: f?.name ?? "sketch", ...(route ? { route } : {}), ...(file ? { file } : {}), ...(state ? { state } : {}) },
        refresh,
        takes,
      );
    },
    // Remove: a blank draft leaves the layout, a proposal is discarded, an explore draft is thrown away with an Undo toast.
    remove: (id: string) => {
      if (id.startsWith("bd:") && blank) blank.removeDraft(id);
      else if (id.startsWith("proposal:") && api?.discardProposal) void api.discardProposal(id.slice("proposal:".length)).then(refresh, refresh);
      else if (id.startsWith("explore:")) void removeExploreDraft(id.slice("explore:".length), refresh);
      else prev?.remove?.(id);
    },
    throwAwaySet: (id: string) => {
      const set = facts.getState().frames[id]?.exploreSet;
      if (id.startsWith("explore:") && set) void throwAwayExploreSet(set.name, refresh, id.slice("explore:".length));
    },
    pickTake: (id) => {
      const take = facts.getState().frames[id]?.take;
      if (take) void post("/api/prototypes/pick", { slug: take.slug, take: take.letter }).then(refresh, refresh);
    },
    pickExplore: (id) => {
      const pick = facts.getState().frames[id]?.pick;
      const peers = pick?.peers ?? [];
      const strip = (x: string) => x.slice("explore:".length);
      const plain = () => post(explorePath(strip(id), "pick"), { losers: peers.map(strip) }).then(refresh, refresh);
      if (!peers.length && !pick?.instead) return;
      // DX-9: an option brought back re-runs its pick as one step ("Picked B instead of A"); any other is a plain pick.
      void exploreStep(explorePath(strip(id), "pick-instead"), (r) => `Picked ${r.option ?? "it"} instead of ${r.instead ?? "the last pick"}`, refresh).then(
        (done) => (done ? undefined : plain()),
        refresh,
      );
    },
    bringBack: (id) => {
      if (!id.startsWith("explore:")) return;
      void exploreStep(explorePath(id.slice("explore:".length), "bring-back"), (r) => `Brought back ${r.option ?? "the option"}`, refresh).catch(refresh);
    },
    makeReal: (id, to = "route") => {
      if (id.startsWith("proposal:")) {
        // A proposal is promoted into the repo as it is (the "other spots" confirm of classic is left out).
        void api?.promoteProposal?.({ name: id.slice("proposal:".length) }).then(refresh, refresh);
        return;
      }
      const mine = facts.getState().frames[id];
      if (mine?.kind === "draft" && !mine.take) {
        // SR-6: a new screen becomes a page with its own route, one step, and a live screen where the draft was.
        const at = place?.doc.getState().frames.find((f) => f.id === id);
        if (at) void makeDraftReal(api, facts, place!, refresh, at, mine);
        return;
      }
      if (!id.startsWith("explore:")) return;
      // FR-19 (E15): into inspa/drafts/ (with its intent) or onto a page. Both are one step History can undo.
      // The explore frame's place is read now: the refresh after the daemon answers takes the explore frame away.
      const at = place?.doc.getState().frames.find((f) => f.id === id);
      const land = async (reply: unknown) => {
        const route = madeRealRoute(reply);
        // It lands where the explore frame was: a Draft frame (inspa/drafts/<name>) or the page's frame.
        if (route && at && place && api?.getWorkspace && api.saveWorkspace) await placeMadeReal(api, facts, place, route, at);
      };
      void makeExploreDraftReal(id.slice("explore:".length), refresh, to, land);
    },
    proposeRoute: (id, route) => {
      const was = facts.getState().frames[id];
      if (was?.kind !== "draft" || was.take) return;
      typedRoutes.set(id, route);
      facts.getState().mirror({ frames: { ...facts.getState().frames, [id]: { ...was, route } } });
    },
  };
}

/** A frame the drafts add (not one of the layout's screens or their takes). */
const isDraftsFrame = (id: string) => id.startsWith("explore:") || id.startsWith("bd:") || id.startsWith("proposal:");

/**
 * `frames` without frame `gone`, with layout frame `next` after the layout's own frames and before the drafts' (the
 * order `withDrafts` keeps), so no other frame moves in the page.
 */
export function withLayoutFrame(frames: readonly Frame[], gone: string, next: Frame): Frame[] {
  const rest = frames.filter((f) => f.id !== gone && f.id !== next.id);
  const at = rest.findIndex((f) => isDraftsFrame(f.id));
  return at < 0 ? [...rest, next] : [...rest.slice(0, at), next, ...rest.slice(at)];
}

/**
 * SR-6: the routes designers typed in new screens' headers, by frame id. Held for this editor session only (the
 * workspace format has no field for it yet, #1386): a reload proposes the route from the name again.
 */
const typedRoutes = new Map<string, string>();

/** A new screen's route: the one typed in its header, else the one its name proposes (`pricing` → `/pricing`). */
export function proposedRouteOf(frameId: string, name: string): string {
  return typedRoutes.get(frameId) ?? proposedScreenRoute(newScreenName(name));
}

/** `inspa/drafts/<slug>/A.tsx` → `slug`; undefined for any other file. */
export function draftSlugOfFile(file: string | undefined): string | undefined {
  return /^inspa\/drafts\/([a-z0-9][a-z0-9-]*)\/[A-Z]\.tsx$/.exec(file ?? "")?.[1];
}

/** The page name a new screen's frame gives: `pricing` (a blank draft's folder name) → `Pricing`; a name as it is. */
export function newScreenName(frameName: string): string {
  const n = frameName.trim();
  return /^[a-z0-9-]+$/.test(n) ? routeLabel(`/${n}`) : n;
}

/**
 * The layout without the new screen's own place: its blank-draft entry (`bd:<id>`), or the layout screen that showed
 * its draft (a one-take screen draft). The made-real screen takes that place.
 */
export function withoutDraftScreen(ws: WorkspaceDoc, frameId: string): WorkspaceDoc {
  if (frameId.startsWith("bd:")) {
    // A blank draft with parts placed on it keeps them: they live only in the layout (no file the page is made from),
    // so it stays beside its new screen rather than being lost.
    const drafts = blankDraftsOf(ws);
    const mine = drafts.find((d) => d.id === frameId.slice("bd:".length));
    return mine && !mine.items.length ? withBlankDrafts(ws, removeDraft(drafts, mine.id)) : ws;
  }
  return ws.screens.some((s) => s.id === frameId) ? { ...ws, screens: ws.screens.filter((s) => s.id !== frameId) } : ws;
}

/**
 * SR-6 (#1386): Make it real on a new screen. The daemon writes its page and its route as one step
 * (`POST /api/drafts/make-page`); the frame then becomes a live screen for the route at the same place. A refusal
 * toasts the daemon's own sentence; an app whose pages are switched by hand (`no-router`) says so and leaves the draft.
 */
export async function makeDraftReal(
  api: InspaApi | undefined,
  facts: FramesStore,
  place: MadeRealPlace,
  refresh: () => void,
  at: Frame,
  mine: FrameFacts,
  make: typeof makeScreenPage = makeScreenPage,
): Promise<MadePage> {
  const name = newScreenName(at.name);
  const route = mine.route || proposedScreenRoute(name);
  const draft = draftSlugOfFile(mine.file);
  const made = await make({ name, ...(route ? { route } : {}), ...(draft ? { draft } : {}) });
  if (!made.ok) {
    // An app whose pages are switched by hand: inspa can't add the route itself, so the agent is offered the router and
    // the page as one run (open: it finds where the app switches pages; SR-6's added-pages diff then adds its screen).
    if (made.reason === "no-router") toast(made.error, { action: { label: "Ask the agent", run: () => askAgentForPage(name, route) } });
    else toast(made.error);
    return made;
  }
  if (api?.getWorkspace && api.saveWorkspace) {
    const placed = await placeMadeReal(api, facts, place, made.route, { ...at, name }, (ws) => withoutDraftScreen(ws, at.id));
    // #1517: the layout swap is not in the step History takes back, so it is remembered with the step's number: Undo of
    // that step puts the draft back, Redo makes it live again (`useMadeRealUndo`).
    const step = (made as { step?: unknown }).step;
    if (placed && typeof step === "number")
      madeReal.set(placed.screen.id, {
        step,
        file: made.file,
        route: made.route,
        screen: placed.screen,
        draftId: at.id,
        draft: draftOf(placed.before, at.id),
        live: true,
      });
  }
  typedRoutes.delete(at.id);
  toast(made.message);
  refresh();
  return made;
}

/** Saves a screen for a made-real explore draft at its frame's place, and draws it at once (the doc and its facts). */
async function placeMadeReal(
  api: InspaApi,
  facts: FramesStore,
  place: MadeRealPlace,
  route: string,
  at: Frame,
  before: (ws: WorkspaceDoc) => WorkspaceDoc = (ws) => ws,
): Promise<{ before: WorkspaceDoc; screen: Screen } | null> {
  const [{ workspace }, appUrl] = await Promise.all([api.getWorkspace!(), place.appUrl()]);
  const made = withMadeReal(before(workspace), route, at);
  if (!made.screen) return null;
  const saved = await api.saveWorkspace!(made.ws);
  // Swap the one frame: the other drafts' frames (takes, explore, blank, proposals) stay mounted, their apps not reloaded.
  // It goes after the layout's frames, where the refresh's `withDrafts` puts it: an iframe moved in the page reloads.
  const next = docOf(saved, appUrl).frames.find((f) => f.id === made.screen!.id);
  if (next) place.doc.getState().mirror({ frames: withLayoutFrame(place.doc.getState().frames, at.id, next) });
  const mine = factsOf(saved)[made.screen.id];
  if (mine) facts.getState().mirror({ frames: { ...facts.getState().frames, [made.screen.id]: mine } });
  return { before: workspace, screen: made.screen };
}

/**
 * A Make it real on a new screen as the layout swap it made (#1517): the live screen it added and the draft it took
 * away, with the session step that wrote the page. The page and the route are in that step, so History's Undo and Redo
 * take them back and bring them again; the layout is not, so `useMadeRealUndo` swaps it to match.
 */
export interface MadeRealSwap {
  /** The session step that wrote the page and the route (make-page's `step`). */
  step: number;
  /** The page file it wrote: that step's own, told apart from a later step with the same number. */
  file: string;
  route: string;
  /** The live screen it put where the draft was. */
  screen: Screen;
  /** The draft's frame id: `bd:<id>`, or the layout screen that showed a one-take screen draft. */
  draftId: string;
  /** What the layout lost for it: the blank draft's entry or the draft's screen; null when it kept it. */
  draft: { kind: "blank"; entry: BlankDraft } | { kind: "screen"; screen: Screen } | null;
  /** The live screen is on the canvas (the step is in the files). */
  live: boolean;
}

/** This editor's made-real swaps, by the live screen's id. Held for the editor session only, like `typedRoutes`. */
const madeReal = new Map<string, MadeRealSwap>();

/** The made-real swaps this editor remembers (tests). */
export const madeRealSwaps = (): ReadonlyMap<string, MadeRealSwap> => madeReal;

/** What `withoutDraftScreen(ws, frameId)` takes out of `ws`: the draft's entry or screen, null when it keeps it. */
export function draftOf(ws: WorkspaceDoc, frameId: string): MadeRealSwap["draft"] {
  if (frameId.startsWith("bd:")) {
    const entry = blankDraftsOf(ws).find((d) => d.id === frameId.slice("bd:".length));
    return entry && !entry.items.length ? { kind: "blank", entry } : null;
  }
  const screen = ws.screens.find((s) => s.id === frameId);
  return screen ? { kind: "screen", screen } : null;
}

type Box = Pick<Screen, "x" | "y" | "w" | "h">;
const boxOf = (b: Box): Box => ({ x: b.x, y: b.y, w: b.w, h: b.h });

/**
 * The layout with a made-real swap taken back (#1517): its live screen gone and the draft where that screen is now
 * (so a move made while it was live is kept). The same layout when there is nothing to take back.
 */
export function withMadeRealUndone(ws: WorkspaceDoc, rec: Pick<MadeRealSwap, "screen" | "draft">): WorkspaceDoc {
  const live = ws.screens.find((s) => s.id === rec.screen.id);
  if (!live) return ws;
  const box = boxOf(live);
  const next: WorkspaceDoc = { ...ws, screens: ws.screens.filter((s) => s.id !== rec.screen.id) };
  if (rec.draft?.kind === "blank") {
    const drafts = blankDraftsOf(next);
    const id = rec.draft.entry.id;
    return drafts.some((d) => d.id === id) ? next : withBlankDrafts(next, [...drafts, { ...rec.draft.entry, ...box }]);
  }
  if (rec.draft?.kind === "screen") {
    const id = rec.draft.screen.id;
    return next.screens.some((s) => s.id === id) ? next : { ...next, screens: [...next.screens, { ...rec.draft.screen, ...box }] };
  }
  return next;
}

/**
 * The layout with a made-real swap made again (#1517, Redo): the draft taken out and the live screen, with its own id,
 * where the draft is now. The same layout when the screen is there already or a screen already shows its route.
 */
export function withMadeRealRedone(ws: WorkspaceDoc, rec: Pick<MadeRealSwap, "screen" | "draftId">): WorkspaceDoc {
  if (ws.screens.some((s) => s.id === rec.screen.id || (s.route === rec.screen.route && !s.branch))) return ws;
  const blank = rec.draftId.startsWith("bd:") ? blankDraftsOf(ws).find((d) => d.id === rec.draftId.slice("bd:".length)) : undefined;
  const at = blank ?? ws.screens.find((s) => s.id === rec.draftId);
  const without = withoutDraftScreen(ws, rec.draftId);
  return { ...without, screens: [...without.screens, { ...rec.screen, ...(at ? boxOf(at) : {}) }] };
}

/**
 * Whether a made-real swap's step is in the files (#1517): History is at or past it (a History move back takes it out),
 * no step since has reverted it (History's ⌘Z is a new Undo step, and that step's own Undo brings it back), and the
 * step there is still its own (a new change made after a move back replaces the steps that were undone). Undefined
 * while the session doesn't list the step yet.
 */
export function madeRealLive(
  rec: Pick<MadeRealSwap, "step" | "file">,
  cur: number,
  steps: readonly Pick<Step, "n" | "files" | "reverts">[],
): boolean | undefined {
  const step = steps.find((s) => s.n === rec.step);
  if (!step) return undefined;
  if (step.files && !step.files.includes(rec.file)) return false;
  if (cur < rec.step) return false;
  // Newest first: a step is in the files unless a later step that is in the files reverted it.
  const reverted = new Set<number>();
  for (const s of [...steps].filter((x) => x.n > rec.step && x.n <= cur).sort((a, b) => b.n - a.n)) {
    if (!reverted.has(s.n)) for (const n of s.reverts ?? []) reverted.add(n);
  }
  return !reverted.has(rec.step);
}

/**
 * Puts the canvas in line with History for each made-real swap (#1517): an Undo of its step swaps the live screen back
 * for the draft, where the screen was; a Redo makes it live again. Each swap is one layout read and save, then the
 * frame is swapped in the doc at once and the drafts are read again (a blank draft's frame comes from the layout).
 */
export async function reconcileMadeReal(
  api: InspaApi,
  doc: DocStore,
  facts: FramesStore,
  session: { cur: number; steps: readonly Pick<Step, "n" | "files" | "reverts">[] },
  appUrl: () => Promise<string | null>,
  refresh: () => void,
): Promise<void> {
  if (!api.getWorkspace || !api.saveWorkspace) return;
  let changed = false;
  for (const [id, rec] of [...madeReal]) {
    const live = madeRealLive(rec, session.cur, session.steps);
    if (live === undefined) continue;
    // Another step has its number now (a new change after a move back): the draft stays, and nothing brings it back.
    const step = session.steps.find((s) => s.n === rec.step);
    if (step?.files && !step.files.includes(rec.file)) madeReal.delete(id);
    if (live === rec.live) continue;
    rec.live = live;
    const [{ workspace }, url] = await Promise.all([api.getWorkspace(), appUrl()]);
    const ws = live ? withMadeRealRedone(workspace, rec) : withMadeRealUndone(workspace, rec);
    if (ws === workspace) continue;
    const saved = await api.saveWorkspace(ws);
    const drawn = docOf(saved, url).frames;
    const now = factsOf(saved);
    if (live) {
      const next = drawn.find((f) => f.id === rec.screen.id);
      if (next) doc.getState().mirror({ frames: withLayoutFrame(doc.getState().frames, rec.draftId, next) });
      if (now[rec.screen.id]) facts.getState().mirror({ frames: { ...facts.getState().frames, [rec.screen.id]: now[rec.screen.id]! } });
      typedRoutes.delete(rec.draftId);
    } else {
      // The live frame goes at once (it would show the app's Not found); a draft screen comes back as its layout frame.
      const back = drawn.find((f) => f.id === rec.draftId);
      const frames = doc.getState().frames;
      doc.getState().mirror({ frames: back ? withLayoutFrame(frames, rec.screen.id, back) : frames.filter((f) => f.id !== rec.screen.id) });
      const others = Object.fromEntries(Object.entries(facts.getState().frames).filter(([k]) => k !== rec.screen.id));
      facts.getState().mirror({ frames: now[rec.draftId] ? { ...others, [rec.draftId]: now[rec.draftId]! } : others });
      // Its header proposes the route it was made at again.
      typedRoutes.set(rec.draftId, rec.route);
    }
    changed = true;
  }
  if (changed) refresh();
}

/**
 * Keeps made-real swaps in line with History (#1517): whenever the session's position or steps change (⌘Z, Redo, a
 * History move, the poll), `reconcileMadeReal` runs, one at a time.
 */
export function useMadeRealUndo(
  api: InspaApi,
  doc: DocStore,
  facts: FramesStore,
  session: Pick<SessionStore, "getState" | "subscribe">,
  appUrl: () => Promise<string | null>,
  refresh: () => void,
): void {
  useEffect(() => {
    let busy = false;
    let again = false;
    const run = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        do {
          again = false;
          const { cur, steps } = session.getState();
          await reconcileMadeReal(api, doc, facts, { cur, steps }, appUrl, refresh).catch(() => undefined);
        } while (again);
      } finally {
        busy = false;
      }
    };
    return session.subscribe((s, prev) => {
      if (madeReal.size && (s.cur !== prev.cur || s.steps !== prev.steps)) void run();
    });
  }, [api, doc, facts, session, appUrl, refresh]);
}

/**
 * Blank drafts' commands (#236): each write reads the layout fresh, changes the one draft's `blankDrafts` entry and
 * saves, one after another (the same queue as the frame writes). The facts are mirrored at once so a move or a delete
 * is not waited for; a new draft reloads the canvas through `refresh` once the daemon answers.
 */
function blankCommands(api: InspaApi, refresh: () => void): NonNullable<FrameCommands["blank"]> & { removeDraft: (id: string) => void } {
  let queue: Promise<unknown> = Promise.resolve();
  const edit = <T>(f: (drafts: BlankDraft[], ws: WorkspaceDoc) => { drafts: BlankDraft[]; out: T }): Promise<T> => {
    const run = queue.then(async () => {
      const { workspace } = await api.getWorkspace!();
      const r = f(blankDraftsOf(workspace), workspace);
      await api.saveWorkspace!(withBlankDrafts(workspace, r.drafts));
      return r.out;
    });
    queue = run.catch(() => undefined);
    return run;
  };
  const key = (frameId: string) => frameId.slice("bd:".length);
  return {
    exploreProject: async () => {
      try {
        const res = await fetch("/api/explore");
        if (!res.ok) return null;
        const b = (await res.json()) as { designSystem?: { source?: string; components?: unknown[]; tokens?: unknown[] } };
        const d = b.designSystem;
        if (!d) return null;
        // The lists Start exploring seeds the draft with (#1794): well-formed entries only, from untrusted JSON.
        const str = (o: unknown, k: string) =>
          o && typeof o === "object" && typeof (o as Record<string, unknown>)[k] === "string" ? ((o as Record<string, unknown>)[k] as string) : null;
        const components = (d.components ?? []).flatMap((c) => (str(c, "name") && str(c, "file") ? [{ name: str(c, "name")!, file: str(c, "file")! }] : []));
        const tokens = (d.tokens ?? []).flatMap((t) =>
          str(t, "name") && str(t, "value") !== null ? [{ name: str(t, "name")!, value: str(t, "value")! }] : [],
        );
        return {
          source: d.source === "starter" ? "starter" : "repo",
          components: d.components?.length ?? 0,
          tokens: d.tokens?.length ?? 0,
          list: { components, tokens },
        };
      } catch {
        return null;
      }
    },
    create: async (at) => {
      try {
        const id = await edit((drafts, ws) => {
          const r = addBlankDraft(drafts, at);
          const mine = r.drafts[r.drafts.length - 1]!;
          // Over a frame already: below everything instead, so a new draft never lands on another.
          const others = [...ws.screens, ...(ws.scratch ?? []), ...drafts];
          if (others.some((o) => mine.x < o.x + o.w && o.x < mine.x + mine.w && mine.y < o.y + o.h && o.y < mine.y + mine.h)) {
            mine.x = Math.min(...others.map((o) => o.x));
            mine.y = Math.max(...others.map((o) => o.y + o.h)) + TAKE_GAP;
          }
          return { drafts: r.drafts, out: r.id };
        });
        refresh();
        return blankFrameId(id);
      } catch {
        return null;
      }
    },
    removeDraft: (frameId) => void edit((drafts) => ({ drafts: removeDraft(drafts, key(frameId)), out: null })).then(refresh, refresh),
  };
}

/**
 * The drafts' facts a re-feed of the layout's facts (`factsOf`, after a move or a size change) took away: the ones it
 * dropped (takes, explore drafts), and the kind and file of a one-take Draft frame it turned back into a route frame,
 * keeping what the layout says of it (theme, data state). Null when nothing was lost.
 */
export function restoredFacts(now: Readonly<Record<string, FrameFacts>>, mine: Readonly<Record<string, FrameFacts>>): Record<string, FrameFacts> | null {
  const back: Record<string, FrameFacts> = {};
  for (const [id, f] of Object.entries(mine)) {
    const cur = now[id];
    if (!cur) back[id] = f;
    else if (cur.kind !== f.kind) back[id] = { ...cur, kind: f.kind, ...(f.file !== undefined ? { file: f.file } : {}) };
  }
  return Object.keys(back).length ? back : null;
}

/** #1935: whether a frame is a real screen the drafts filter dims (options, takes and drafts of any kind never are). */
export function dimmedUnder(filter: DraftFilter, frame: Pick<Frame, "id" | "draft">, facts: Pick<FrameFacts, "kind" | "proposal">): boolean {
  const draft = !!frame.draft || facts.kind === "draft" || !!facts.proposal || frame.id.startsWith("option-") || frame.id.includes("~take-");
  return draftFilterView(filter, { explore: facts.kind === "explore", draft }) === "dim";
}

/**
 * Feeds the drafts into the doc and the frame facts once the layout has loaded, and again after `refresh()`. The layout
 * is the host's (`useHostFrames` writes it); this only swaps screen drafts for their takes and adds explore frames, so it
 * keeps the originals it swapped out (`swapped`) to rebuild from. The facts it adds are put back whenever the layout's
 * own facts replace the store's frames (a move saves and re-feeds them).
 */
export function useHostDrafts(api: InspaApi, doc: DocStore, facts: FramesStore, appUrl: () => Promise<string | null>, showRejected = false): () => void {
  const [tick, setTick] = useState(0);
  const filter = useDraftFilter();
  const mine = useRef<Record<string, FrameFacts>>({});
  const swapped = useRef(new Map<string, Frame>());
  const hidden = useRef(new Map<string, Frame>());
  useEffect(() => {
    let live = true;
    const run = async () => {
      if (!doc.getState().loaded) return;
      const [url, read, ws] = await Promise.all([
        appUrl(),
        readDrafts(api.listPrototypes?.bind(api), undefined, api.listProposals?.bind(api)),
        api.getWorkspace?.().then(
          (r) => r.workspace,
          () => null,
        ) ?? null,
      ]);
      if (!live) return;
      // Back to the layout's own frames: takes become their draft, explore frames go.
      const base: Frame[] = [];
      for (const f of doc.getState().frames) {
        const m = takeOf(f.id);
        if (f.id.startsWith("explore:") || f.id.startsWith("bd:") || f.id.startsWith("proposal:")) continue;
        if (!m) base.push(f);
        else if (!base.some((b) => b.id === m[1])) {
          const was = swapped.current.get(m[1]!);
          if (was) base.push({ ...was, x: f.x, y: f.y });
        }
      }
      for (const f of hidden.current.values()) if (!base.some((b) => b.id === f.id)) base.push(f);
      for (const f of base) swapped.current.set(f.id, f);
      // A screen draft whose folder is gone (its Make it real undone) waits off the canvas; a redo brings it back.
      const gone = read.listed ? goneDrafts(base, read.prototypes) : [];
      hidden.current = new Map(gone.map((f) => [f.id, f]));
      const d = withDrafts(
        gone.length ? base.filter((f) => !gone.includes(f)) : base,
        read.prototypes,
        read.explore,
        url,
        read.exploreSrc,
        ws ? blankDraftsOf(ws) : [],
        read.proposals,
        showRejected,
        facts.getState().frames,
        filter,
      );
      mine.current = d.facts;
      setExplorePiles(d.piles);
      setEarlierExplorations(read.earlier);
      doc.getState().mirror({ frames: withBoxes(d.frames) });
      facts.getState().mirror({ frames: { ...facts.getState().frames, ...d.facts } });
    };
    void run();
    const off = doc.subscribe((s, prev) => {
      if (s.loaded && !prev.loaded) void run();
    });
    const offFacts = facts.subscribe((s) => {
      const back = restoredFacts(s.frames, mine.current);
      if (back) facts.getState().mirror({ frames: { ...s.frames, ...back } });
    });
    return () => {
      live = false;
      off();
      offFacts();
    };
  }, [api, doc, facts, appUrl, tick, showRejected, filter]);
  // #1935: Drafts only dims the real screens. Kept on whatever re-feeds the facts (a move, a reload of the layout).
  useEffect(() => {
    const apply = () => {
      const now = facts.getState().frames;
      const next: Record<string, FrameFacts> = {};
      for (const f of doc.getState().frames) {
        const cur = now[f.id];
        if (!cur) continue;
        const want = dimmedUnder(filter, f, cur);
        if (!!cur.dimmed !== want) next[f.id] = { ...cur, dimmed: want };
      }
      if (Object.keys(next).length) facts.getState().mirror({ frames: { ...now, ...next } });
    };
    apply();
    const offFacts = facts.subscribe(apply);
    const offDoc = doc.subscribe(apply);
    return () => {
      offFacts();
      offDoc();
    };
  }, [doc, facts, filter]);
  // Another host part changed what the drafts are (the runs' Pick keeps the losing options as explore drafts, RN-8).
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener("inspa:drafts-changed", on);
    return () => window.removeEventListener("inspa:drafts-changed", on);
  }, []);
  return useCallback(() => setTick((t) => t + 1), []);
}
