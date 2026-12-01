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
  dropBlankItem,
  isWireframe,
  WIREFRAME_FILE,
  wireframeLibrary,
  type BlankItem,
  type DocStore,
  type Frame,
  type FrameCommands,
  type FrameFacts,
  type FramesStore,
  sketchDraftName,
  type SketchDraftMark,
  toast,
} from "@inspa/editor";
import { useEffect, useRef, useState } from "react";
import type { InspaApi } from "../api.js";
import type { ExploreDraftRecord } from "@inspa/protocol";
import type { ProposalInfo } from "../api/proposals.js";
import type { PrototypeInfo } from "../api/prototypes.js";
import { addBlankDraft, blankDraftsOf, draftLayout, removeDraft, withBlankDrafts, type BlankDraft } from "../blankDraftModel.js";
import { newId, type Screen, type WorkspaceDoc } from "../canvasModel.js";
import { takeRoute } from "../CanvasProposals.js";
import { docOf } from "./EditorHost.js";
import { initialProps, libraryUrl } from "../library.js";
import { httpDraftCodegen } from "../modes/draftCodegen.js";
import { draftLinkApi } from "../modes/draftLink-api.js";
import { exploreDraftFrame, shownDraftFrames } from "../modes/draftFrames.js";
import { exploreApi } from "../modes/explore-api.js";
import { factsOf, withBoxes } from "./hostFrames.js";
import { prototypeSlugOf } from "../PrototypeLink.js";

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
      if (proto) facts[f.id] = { ...blank("draft", proto.file), viewport: f.w, ...known[f.id], kind: "draft", file: proto.file };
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
  // Blank-canvas drafts (#236): `bd:<id>` frames carrying what is placed on them.
  for (const d of blanks) {
    const id = blankFrameId(d.id);
    frames.push({ id, name: d.draft, route: "", x: d.x, y: d.y, w: d.w, h: d.h, src: null, draft: true });
    facts[id] = {
      ...blank("draft", `inspa/drafts/${d.draft}/A.tsx`),
      viewport: d.w,
      blank: {
        draft: d.draft,
        items: d.items.map((i) => ({
          ...i,
          src: isWireframe({ import: i.import }) ? null : libraryUrl(appUrl, { name: i.component, file: i.import }, i.props, null),
        })),
      },
    };
  }
  const bottom = frames.reduce((m, f) => Math.max(m, f.y + f.h), 0);
  const left = frames.reduce((m, f) => Math.min(m, f.x), 0);
  let x = left;
  for (const r of shownDraftFrames(explore.map((e) => exploreDraftFrame(e, { showDrafts: showRejected, src: exploreSrc[e.id] ?? null })))) {
    const id = r.id;
    // The render's page is root-relative to the app (the harness), not to inspa: resolve it like the take frames do.
    frames.push({ id, name: r.name, route: r.facts.file, x, y: bottom + TAKE_GAP + 32, w: EXPLORE_W, h: EXPLORE_H, src: r.src && abs(appUrl, r.src) });
    const rec = explore.find((e) => `explore:${e.id}` === id);
    const peers =
      rec && !rec.rejected
        ? explore.filter((e) => e !== rec && !e.rejected && JSON.stringify(e.parent) === JSON.stringify(rec.parent)).map((e) => `explore:${e.id}`)
        : [];
    facts[id] = {
      ...blank("explore", r.facts.file),
      viewport: EXPLORE_W,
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
          ? { pick: { rejected: false, peers } }
          : {}),
    };
    x += EXPLORE_W + TAKE_GAP;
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
  return { frames, facts };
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
}> {
  const api = exploreApi({ base: "", fetchImpl });
  let listed = false;
  const [prototypes, explore] = await Promise.all([
    listPrototypes?.().then(
      (p) => ((listed = true), p),
      () => [],
    ) ?? [],
    api.listExploreDrafts().catch(() => []),
  ]);
  const exploreSrc: Record<string, string | null> = {};
  await Promise.all(
    explore.map(async (e) => {
      exploreSrc[e.id] = await api.exploreDraftPage(e.id).catch(() => null);
    }),
  );
  return { prototypes, listed, explore, exploreSrc, proposals: (await listProposals?.().catch(() => [])) ?? [] };
}

/** The frames showing a screen draft (`/__inspa/proto/<slug>`) that is no longer in inspa/drafts/. */
export function goneDrafts(frames: readonly Frame[], prototypes: readonly PrototypeInfo[]): Frame[] {
  return frames.filter((f) => {
    const slug = prototypeSlugOf(f.route);
    return !!slug && !prototypes.some((p) => p.slug === slug);
  });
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
const explorePath = (id: string, action?: string) => `${EXPLORE_PATH}/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;
const sentence = (e: unknown) => (e instanceof Error && e.message ? e.message.replace(/\.$/, "") : "That didn't work");

/**
 * Throws an explore draft away (FR-19, #446: one step, undoable): DELETE takes it off the canvas, and the toast's Undo
 * puts it back from the ref (`/restore`). Each says what happened in a toast; a refusal says why in its own words.
 */
export async function removeExploreDraft(id: string, refresh: () => void): Promise<void> {
  try {
    await call("DELETE", explorePath(id));
  } catch (e) {
    toast(`Couldn't remove ${id}: ${sentence(e)}`);
    return;
  }
  refresh();
  toast(`Removed ${id}`, {
    undo: () =>
      void call("POST", explorePath(id, "restore")).then(
        () => {
          refresh();
          toast(`Brought back ${id}`);
        },
        (e: unknown) => toast(`Couldn't bring back ${id}: ${sentence(e)}`),
      ),
  });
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
  to: "route" | "draft" = "route",
  land?: (reply: unknown) => Promise<void>,
): Promise<void> {
  let reply: Record<string, unknown>;
  try {
    reply = await call("POST", explorePath(id, "make-real"), { to });
  } catch (e) {
    const offer = to === "route" && e instanceof Refused && (e.reason === "invalid-request" || e.reason === "taken");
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
  const { made } = reply as { made?: { name?: string; page?: { route?: string } } };
  toast(made?.page?.route ? `Made ${id} real at ${made.page.route}` : `Made ${id} real as the draft ${made?.name ?? id}`);
}

/**
 * Make this on a frame's sketch (P0-12, #449, #775; PF-Explore "Sketch to lo-fi draft"): `POST /api/sketch-drafts`
 * makes one lo-fi explore draft from the marks, built from the project's components (the starter kit when it has none),
 * with no agent run. Over a screen it carries the screen as its parent, so it sits beside it. The canvas reloads and
 * the toast names the draft; a refusal says why in its own words. Resolves true when the draft was made.
 */
export async function makeSketchDraft(
  marks: readonly SketchDraftMark[],
  frame: { name: string; route?: string },
  refresh: () => void,
): Promise<boolean> {
  const name = sketchDraftName(frame.name);
  let reply: Record<string, unknown>;
  try {
    reply = await call("POST", "/api/sketch-drafts", { marks, name, ...(frame.route ? { parent: { route: frame.route } } : {}) });
  } catch (e) {
    toast(`Couldn't make a draft from this sketch: ${sentence(e)}`);
    return false;
  }
  refresh();
  const kept = Array.isArray(reply.explore) ? reply.explore.length : 0;
  const made = typeof reply.name === "string" ? reply.name : name;
  // No design open: the takes came back but nothing kept them on the canvas.
  toast(kept ? `Made a lo-fi draft, ${made}` : `Made a lo-fi draft, ${made}, but open a design to keep it on the canvas`);
  return kept > 0;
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
): Pick<FrameCommands, "pickTake" | "pickExplore" | "makeReal" | "blank" | "remove" | "makeSketch"> {
  const blank = api?.getWorkspace && api.saveWorkspace ? blankCommands(api, facts, refresh) : undefined;
  return {
    ...(blank ? { blank } : {}),
    makeSketch: (id, marks) => {
      const f = place?.doc.getState().frames.find((x) => x.id === id);
      // A screen's route makes it the draft's parent; a draft frame has none.
      const route = facts.getState().frames[id]?.kind === "route" ? f?.route : undefined;
      return makeSketchDraft(marks, { name: f?.name ?? "sketch", ...(route ? { route } : {}) }, refresh);
    },
    // Remove: a blank draft leaves the layout, a proposal is discarded, an explore draft is thrown away with an Undo toast.
    remove: (id: string) => {
      if (id.startsWith("bd:") && blank) blank.removeDraft(id);
      else if (id.startsWith("proposal:") && api?.discardProposal) void api.discardProposal(id.slice("proposal:".length)).then(refresh, refresh);
      else if (id.startsWith("explore:")) void removeExploreDraft(id.slice("explore:".length), refresh);
      else prev?.remove?.(id);
    },
    pickTake: (id) => {
      const take = facts.getState().frames[id]?.take;
      if (take) void post("/api/prototypes/pick", { slug: take.slug, take: take.letter }).then(refresh, refresh);
    },
    pickExplore: (id) => {
      const peers = facts.getState().frames[id]?.pick?.peers ?? [];
      const strip = (x: string) => x.slice("explore:".length);
      if (peers.length) void post(`/api/explore-drafts/${encodeURIComponent(strip(id))}/pick`, { losers: peers.map(strip) }).then(refresh, refresh);
    },
    makeReal: (id, to = "route") => {
      if (id.startsWith("proposal:")) {
        // A proposal is promoted into the repo as it is (the "other spots" confirm of classic is left out).
        void api?.promoteProposal?.({ name: id.slice("proposal:".length) }).then(refresh, refresh);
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

/** Saves a screen for a made-real explore draft at its frame's place, and draws it at once (the doc and its facts). */
async function placeMadeReal(api: InspaApi, facts: FramesStore, place: MadeRealPlace, route: string, at: Frame): Promise<void> {
  const [{ workspace }, appUrl] = await Promise.all([api.getWorkspace!(), place.appUrl()]);
  const made = withMadeReal(workspace, route, at);
  if (!made.screen) return;
  const saved = await api.saveWorkspace!(made.ws);
  // Swap the one frame: the other drafts' frames (takes, explore, blank, proposals) stay mounted, their apps not reloaded.
  // It goes after the layout's frames, where the refresh's `withDrafts` puts it: an iframe moved in the page reloads.
  const next = docOf(saved, appUrl).frames.find((f) => f.id === made.screen!.id);
  if (next) place.doc.getState().mirror({ frames: withLayoutFrame(place.doc.getState().frames, at.id, next) });
  const mine = factsOf(saved)[made.screen.id];
  if (mine) facts.getState().mirror({ frames: { ...facts.getState().frames, [made.screen.id]: mine } });
}

/**
 * Blank drafts' commands (#236): each write reads the layout fresh, changes the one draft's `blankDrafts` entry and
 * saves, one after another (the same queue as the frame writes). The facts are mirrored at once so a move or a delete
 * is not waited for; a drop, a new draft and Make code reload the canvas through `refresh` once the daemon answers.
 */
function blankCommands(api: InspaApi, facts: FramesStore, refresh: () => void): NonNullable<FrameCommands["blank"]> & { removeDraft: (id: string) => void } {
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
  let library: Promise<Awaited<ReturnType<NonNullable<InspaApi["getComponentLibrary"]>>> | null> | null = null;
  const codegen = httpDraftCodegen({ base: "", fetchImpl: (...a) => fetch(...a) });
  const link = draftLinkApi({ base: "", fetchImpl: (...a) => fetch(...a) });
  const draftOf = async (frameId: string): Promise<BlankDraft> => {
    const { workspace } = await api.getWorkspace!();
    const d = blankDraftsOf(workspace).find((x) => x.id === key(frameId));
    if (!d) throw new Error("the draft is no longer on the canvas");
    return d;
  };
  return {
    drop: async (frameId, c, at) => {
      library ??= api.getComponentLibrary?.().catch(() => null) ?? Promise.resolve(null);
      const lib = await library;
      const wf = c.file === WIREFRAME_FILE && wireframeLibrary().some((x) => x.name === c.name);
      const e = lib?.harness ? lib.components.find((x) => x.name === c.name && x.file === c.file) : undefined;
      if (!e && !wf) return;
      await edit((drafts) => {
        const d = drafts.find((x) => x.id === key(frameId));
        if (!d) return { drafts, out: null };
        const r = dropBlankItem(d.items, d, { component: e?.name ?? c.name, import: e?.file ?? c.file, props: e ? initialProps(e) : {} }, at);
        return { drafts: drafts.map((x) => (x.id === d.id ? { ...x, items: r.items } : x)), out: null };
      }).then(refresh, refresh);
    },
    setItems: (frameId, items: readonly BlankItem[]) => {
      const f = facts.getState().frames[frameId];
      if (f?.blank) facts.getState().mirror({ frames: { ...facts.getState().frames, [frameId]: { ...f, blank: { ...f.blank, items } } } });
      void edit((drafts) => ({
        drafts: drafts.map((d) => (d.id === key(frameId) ? { ...d, items: items.map(({ src: _src, ...i }) => i) } : d)),
        out: null,
      })).then(refresh, refresh);
    },
    exploreProject: async () => {
      try {
        const res = await fetch("/api/explore");
        if (!res.ok) return null;
        const b = (await res.json()) as { designSystem?: { source?: string; components?: unknown[]; tokens?: unknown[] } };
        const d = b.designSystem;
        return d ? { source: d.source === "starter" ? "starter" : "repo", components: d.components?.length ?? 0, tokens: d.tokens?.length ?? 0 } : null;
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
    makeCode: async (frameId) => {
      const r = await codegen.makeCode(draftLayout(await draftOf(frameId)));
      return { file: r.file, items: r.items, offToken: (r as { offToken?: unknown[] }).offToken?.length ?? 0 };
    },
    // Make it real (FR-19, #722): the route links a draft that has code, so a draft with none gets it first.
    linkTargets: async (frameId) => {
      const d = await draftOf(frameId);
      try {
        return await link.targets(d.draft);
      } catch (e) {
        if ((e as { status?: number }).status !== 404) throw e;
        await codegen.makeCode(draftLayout(d));
        return link.targets(d.draft);
      }
    },
    makeReal: async (frameId, to) => {
      const d = await draftOf(frameId);
      // The latest arrangement goes with it: the link reads what is on disk.
      await codegen.makeCode(draftLayout(d));
      const r = await link.link(d.draft, to);
      refresh();
      return { name: r.root.split(/[\\/]/).filter(Boolean).pop() ?? r.root, swapped: r.swapped, kept: r.kept, context: r.context };
    },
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

/**
 * Feeds the drafts into the doc and the frame facts once the layout has loaded, and again after `refresh()`. The layout
 * is the host's (`useHostFrames` writes it); this only swaps screen drafts for their takes and adds explore frames, so it
 * keeps the originals it swapped out (`swapped`) to rebuild from. The facts it adds are put back whenever the layout's
 * own facts replace the store's frames (a move saves and re-feeds them).
 */
export function useHostDrafts(api: InspaApi, doc: DocStore, facts: FramesStore, appUrl: () => Promise<string | null>, showRejected = false): () => void {
  const [tick, setTick] = useState(0);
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
      );
      mine.current = d.facts;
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
  }, [api, doc, facts, appUrl, tick, showRejected]);
  // Another host part changed what the drafts are (the runs' Pick keeps the losing options as explore drafts, RN-8).
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener("inspa:drafts-changed", on);
    return () => window.removeEventListener("inspa:drafts-changed", on);
  }, []);
  return () => setTick((t) => t + 1);
}
