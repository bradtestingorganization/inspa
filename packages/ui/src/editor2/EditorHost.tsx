/**
 * The host of the new editor (#312): mounts @inspa/editor in place of the classic shell and feeds its session store
 * from the local API, which is all the daemon offers the editor until the protocol client and its events land (#18).
 * It reads the project's name and app (`/api/config`), the session's steps (`/api/session`, again every few seconds
 * while the tab is visible and whenever it comes back to it) and who is here (the presence room), and turns the
 * editor's commands into the calls they stand for. The editor itself reads none of this API.
 *
 * The client the project runs under (`/api/workspaces`, #278) goes in front of the project's name; a server without
 * workspaces answers 404 and nothing is drawn.
 *
 * It also feeds the editor's doc store from the canvas layout (`/api/workspace`): each screen becomes a free frame and
 * each flow's consecutive screens an arrow, and the layout's sections are left out (master doc › E00: no screen groups
 * on the canvas). Scratch drafts are frames with a Draft badge. The new editor only reads the layout in this slice:
 * the classic shell still owns the file and its sections, so nothing here writes it.
 *
 * Styles: the classic sheet (styles.css) is loaded too, because main.tsx imports Home statically, so the new editor
 * must not lean on it or be broken by it. The editor brings the tokens and the kit's islands, and this host adds the
 * kit's controls (kit.css, the buttons and avatars the islands hold) with the Ink aliases they use.
 */
import {
  createDocStore,
  createFakeSnapshotSource,
  createSessionStore,
  Editor,
  needsExample,
  NO_SNAPSHOTS,
  compose,
  type Arrow,
  type DocData,
  type Depth,
  type DesignWrite,
  type DocStore,
  type FramesStore,
  type EditorCommands,
  type Frame,
  type Person,
  type SessionData,
  type RunsStore,
  type SessionStore,
  type SnapshotSource,
  type Step,
} from "@inspa/editor";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inspectorCommands, writeDesign } from "./hostInspector.js";
import "../tokens.css";
import "../kit.css";
import { setupNotices } from "../api/setup.js";
import { createApi, resolveAppUrl, type InspaApi, type SessionInfo } from "../api.js";
import { presenceRoom, usePeople, type PresenceRoom, type PresenceState } from "../app/usePresence.js";
import { harnessUrl } from "../components.js";
import { pinnedFrames, screenRoute, screenTitle, stateFrames, type WorkspaceDoc } from "../canvasModel.js";
import { stepTitle } from "../History.js";
import { requestLauncher } from "../shell/InspaHome.js";
import { claimProjectState } from "./projectState.js";
import { isFolderPath, launcherLink, nativeFolderPicker, type LauncherIntent } from "../shell/launcherLink.js";
import { importCommands, readSampleData } from "./importHost.js";
import { designTokens } from "./designTokens.js";
import { useHostFrameMenu } from "./hostFrameMenu.js";
import { useHostMeasure } from "./hostMeasure.js";
import { useHostFrames, withBoxes } from "./hostFrames.js";
import { createDaemonSnapshots } from "./hostSnapshots.js";
import { flowsCommands, flowsOf } from "./hostFlows.js";
import { usePagesHost } from "./hostPages.js";
import { useHostEdits } from "./hostEdits.js";
import { useHostConnectors } from "./hostConnectors.js";
import { useHostFrameOps } from "./hostFrameOps.js";
import { imageNoteCommand, notesCommands, notesOf } from "./hostNotes.js";
import { useHostDataGaps } from "./hostDataGaps.js";
import { useHostBuildState, useHostFrameStatus, useHostFrameUpdates } from "./hostFrameStatus.js";
import { useHostStates } from "./hostStates.js";
import { bringBackExploration, draftCommands, useHostDrafts, useMadeRealUndo } from "./hostDrafts.js";
import { FIRST_DRAFTS_PARAM, firstDraftsPrompt, placeFirstDraft, startFirstDrafts } from "../modes/promptDrafts.js";
import { useHostViewports } from "./hostViewports.js";
import { useHostLocks } from "./hostLocks.js";
import { useHostRuns } from "./hostRuns.js";
import { type AgentSetup, agentConnected, useHostComposer } from "./hostComposer.js";
import { useHostFrameFix } from "./hostFrameFix.js";
import { decisionsCommands } from "./decisionsHost.js";
import { panelsCommands } from "./panelsHost.js";
import { systemCommands } from "./hostSystem.js";
import { homeCommands, loadRecent } from "./homeHost.js";
import { cloudShareCommands, shareCommands } from "./shareHost.js";
import { useCloudHost } from "./cloudHost.js";
import { connectionsCommands } from "./connectionsHost.js";
import { clientCommands, clientOf } from "./clientHost.js";
import { sourceCommands } from "./hostSource.js";
import { sessionCommands, sessionViewCommands } from "./sessionHost.js";
import { useAppStatusFeed } from "./hostAppStatus.js";
import { leftoverCommands, useBranchFacts } from "./leftoversHost.js";
import { handoffCommands } from "./handoffHost.js";
import { watchUpdateReady } from "./hostUpdate.js";
import { exportCommands } from "./exportHost.js";
import { toolsCommands } from "./hostPresent.js";
import { propsCommands } from "./hostProps.js";
import { axisFrames, readAxes, withSpread } from "./hostSpread.js";

/** How often the session is read again while the tab is visible, in ms (until session events, #18). */
export const SESSION_POLL_MS = 3000;

export interface EditorHostProps {
  api?: InspaApi;
  search?: string;
  /** Leaves for another page (the launcher, the classic editor). Default: this tab goes there. */
  go?: (url: string) => void;
  /** The presence room (tests). Default: this tab's. */
  room?: PresenceRoom;
  /** The session store to feed (tests). Default: a new one per mount. */
  store?: SessionStore;
  /** The doc store to feed (tests). Default: a new one per mount. */
  doc?: DocStore;
}

/** A screen's URL in the app (its route resolved against the app's URL), or null when there is no app or the route needs an example. */
export function frameSrc(appUrl: string | null, route: string): string | null {
  if (!appUrl || needsExample(route)) return null;
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return null;
  }
}

/**
 * The canvas layout as the editor's frames and arrows (#312, part 2). Frames come in flow order: each flow's screens
 * in turn, then the screens in no flow, then the drafts. Sections are dropped (no screen groups), and so is
 * everything else that is not a screen, a draft or a note (sketches, component nodes) until the slices that draw them.
 */
export function docOf(file: WorkspaceDoc, appUrl: string | null, mainUrl: string | null = null): Pick<DocData, "frames" | "arrows" | "notes" | "flows"> {
  // Spread is this person's view (FR-7): the rows they spread are composed here, never saved in the layout.
  const axes = readAxes();
  const ws = withSpread(file, undefined, axes);
  const byId = new Map(ws.screens.map((s) => [s.id, s]));
  const order: string[] = [];
  const seen = new Set<string>();
  for (const id of [...(ws.flows ?? []).flatMap((f) => f.screens), ...ws.screens.map((s) => s.id)]) {
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  const frames: Frame[] = order.map((id) => {
    const s = byId.get(id)!;
    const main = s.branch === "main";
    return {
      id: s.id,
      name: main ? `main · ${screenTitle(s)}` : screenTitle(s),
      route: s.route,
      x: s.x,
      y: s.y,
      w: s.w,
      h: s.h,
      src: frameSrc(main ? mainUrl : appUrl, screenRoute(s, null)),
    };
  });
  // Spread states (FR-7) and pinned states (FR-10) sit in a row right of their screen, and move with it.
  const withRows: Frame[] = [];
  for (const f of frames) {
    withRows.push(f);
    const s = byId.get(f.id);
    if (!s) continue;
    for (const r of stateFrames(s)) {
      withRows.push({
        id: `${s.id}~state-${r.state}`,
        name: r.label,
        route: s.route,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        src: frameSrc(appUrl, screenRoute({ ...s, dataState: r.state }, null)),
        stateOf: s.id,
      });
    }
    for (const r of pinnedFrames(s)) {
      withRows.push({
        id: `${s.id}~pin-${r.pin.id}`,
        name: r.pin.name,
        route: r.pin.route,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        src: frameSrc(appUrl, r.pin.route),
        stateOf: s.id,
        recipe: r.pin.recipe,
      });
    }
    // Spread sizes and themes (FR-7), right of the states and pins: the screen at each width, or in each theme.
    for (const r of axisFrames(s, axes[s.id]))
      withRows.push({
        id: r.id,
        name: r.label,
        route: s.route,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        // A states × sizes cell shows its state (FR-7); a size or theme frame shows the screen as it is.
        src: r.state ? frameSrc(appUrl, screenRoute({ ...s, dataState: r.state }, null)) : f.src,
        stateOf: s.id,
      });
  }
  frames.splice(0, frames.length, ...withBoxes(withRows));
  for (const d of ws.scratch ?? []) {
    if (d.kind !== "draft") continue;
    frames.push({ id: d.id, name: d.name?.trim() || "New screen", route: "", x: d.x, y: d.y, w: d.w, h: d.h, src: null, draft: true });
  }
  // Components placed from the Design system sheet: one live render of the component, through the app's harness page.
  for (const c of ws.components ?? []) {
    const src = appUrl ? harnessUrl(appUrl, c) : null;
    frames.push({ id: c.id, name: c.name, route: "", x: c.x, y: c.y, w: c.w, h: c.h, src: src ? `${src}&single=1` : null });
  }
  // No arrows from the layout: a connector is a link the engine found (hostConnectors, FR-12). A flow orders screens
  // (FR-14) but draws no arrow of its own, so a flow between screens that do not link shows no connector.
  const arrows: Arrow[] = [];
  // Canvas notes (FR-16), each anchored to the frame its corner is on.
  // Flows (FR-14): the Screens panel lists them first; picking one dims the rest and numbers its steps.
  return { frames, arrows, notes: notesOf(ws, frames), flows: flowsOf(ws) };
}

/** The client this project runs under (#278); the mapping lives in clientHost.ts. */
export { clientOf };

/** The window event that tells the host an agent started or stopped working here (until run events, #18). */
export const AGENT_EVENT = "inspa:agent";

/** `http://localhost:5173/` → `localhost:5173`, the project popover's Dev server fact. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * One daemon step as History and changes (C11) draws it: what made it, the prompt and the agent's summary, the
 * element, the files, when, the cost when the agent reported one, its run (#879: a run's steps are one turn) and its check.
 */
export function stepOf(s: SessionInfo["steps"][number]): Step {
  const at = Date.parse(s.at);
  const cost = (s as { usage?: { costUsd?: number } }).usage?.costUsd;
  return {
    n: s.n,
    label: stepTitle(s),
    ...(s.route ? { route: s.route } : {}),
    ...(s.kind ? { kind: s.kind } : {}),
    ...(s.prompt ? { prompt: s.prompt } : {}),
    ...(s.summary ? { summary: s.summary } : {}),
    ...(s.component ? { component: s.component } : {}),
    ...(s.src ? { src: s.src } : {}),
    ...(s.files?.length ? { files: s.files } : {}),
    ...(Number.isFinite(at) ? { at } : {}),
    // AU-11: the turn names the agent that made it (its adapter, "claude" → "Claude Code" in History), not the model:
    // "default" is a model id. Steps saved before #141 name only a model; one other than "default" still says something.
    ...(s.agent ? { agent: s.agent } : s.model && s.model !== "default" ? { agent: s.model } : {}),
    ...(typeof cost === "number" ? { cost } : {}),
    ...(s.direct ? { direct: true } : {}),
    ...(s.runId ? { runId: s.runId } : {}),
    ...(s.check ? { check: s.check } : {}),
    ...(s.reverts?.length ? { reverts: s.reverts } : {}),
  };
}

/**
 * Is this canvas linked to a repo (`GET /api/drafts/file`, #722)? Null when the daemon doesn't say: the depth then
 * stays a repo file's, so nothing the person had is hidden.
 */
export async function readRepoLinked(fetchImpl: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const r = await fetchImpl("/api/drafts/file");
    if (!r.ok) return null;
    const b = (await r.json()) as { repoLinked?: unknown };
    return typeof b.repoLinked === "boolean" ? b.repoLinked : null;
  } catch {
    return null;
  }
}

/** The session's steps as the editor's History shows them (step 0, the session's start, is not a step). */
export function stepsOf(session: SessionInfo | null): Pick<SessionData, "steps" | "cur" | "session" | "handoff"> {
  if (!session) return { steps: [], cur: 0, session: null, handoff: { ready: 0, available: false } };
  const steps: Step[] = session.steps.filter((s) => s.n > 0).map(stepOf);
  return { steps, cur: session.cur, session: session.name || null, handoff: { ready: session.cur, available: true } };
}

/**
 * Calls `onLand` each time a run lands (a run seen as landed for the first time), so the session's steps are read then
 * and not on the next poll: a Landed card with History's count and Send to dev still at their old values reads as
 * if the change went nowhere. Returns the unsubscribe.
 */
export function watchLandings(runs: Pick<RunsStore, "getState" | "subscribe">, onLand: () => void): () => void {
  const seen = new Set(runs.getState().runs.flatMap((r) => (r.state === "landed" ? [r.id] : [])));
  return runs.subscribe((s) => {
    let landed = false;
    for (const r of s.runs) {
      if (r.state !== "landed" || seen.has(r.id)) continue;
      seen.add(r.id);
      landed = true;
    }
    if (landed) onLand();
  });
}

/** The presence room as the editor's people: you first, then the others, in the kit's four colours by order. */
export function peopleOf(presence: PresenceState): Pick<SessionData, "you" | "people"> {
  const you: Person | null = presence.you ? { id: presence.you.id, name: presence.you.name } : null;
  return {
    you,
    people: presence.peers.map((p) => ({
      id: p.id,
      name: p.name,
      ...(presence.moved.get(p.id) ? { lastActive: presence.moved.get(p.id)! } : {}),
      // A pointer on the canvas is in canvas px (this editor sends it so); one inside a screen is not drawn here.
      ...(!p.view && p.cursor ? { cursor: { x: p.cursor.x, y: p.cursor.y } } : {}),
      // The screen they are on and what they have selected there (E13 PP-3).
      ...(p.view?.url ? { route: p.view.url } : {}),
      ...(p.focus ? { focus: { src: p.focus.src, label: p.focus.label } } : {}),
    })),
  };
}

/**
 * Where the frames' snapshot tiles come from (SH-3): the daemon's shots. `?snapshots=fake` paints a fake tile for
 * every frame instead (e2e and demos of the level of detail): never the default, so nobody mistakes it for their app.
 */
export function snapshotsFor(search: string, doc?: DocStore, frames?: FramesStore): SnapshotSource {
  if (new URLSearchParams(search).get("snapshots") === "fake") return createFakeSnapshotSource();
  return doc ? createDaemonSnapshots(doc, frames) : NO_SNAPSHOTS;
}

const defaultGo = (url: string) => window.location.assign(url);

export function EditorHost({ api: apiProp, search, go = defaultGo, room, store: storeProp, doc: docProp }: EditorHostProps) {
  const api = useMemo(() => apiProp ?? createApi(), [apiProp]);
  const [own] = useState(() => storeProp ?? createSessionStore());
  const store = storeProp ?? own;
  const [ownDoc] = useState(() => docProp ?? createDocStore());
  const doc = docProp ?? ownDoc;
  const query = search ?? window.location.search;
  const [agentSetup, setAgentSetup] = useState<AgentSetup | null>(null);

  // The canvas layout, once the app's URL is known (the frames load the app). A first open has none yet: usePagesHost
  // lays the app's pages out and shows them.
  useEffect(() => {
    let live = true;
    void Promise.all([resolveAppUrl(api, query), api.getWorkspace ? api.getWorkspace() : null]).then(
      ([url, r]) =>
        live &&
        !(r?.fresh && api.getRoutes && api.saveWorkspace) &&
        doc.getState().mirror({ ...(r ? docOf(r.workspace, url) : { frames: [], arrows: [], notes: [], flows: [] }), loaded: true }),
      () => live && doc.getState().mirror({ loaded: true }),
    );
    return () => {
      live = false;
    };
  }, [api, query, doc]);

  useEffect(() => {
    let live = true;
    const facts = () => store.getState().facts;
    api.getConfig?.().then(
      (c) => {
        // Another project's canvas state on this origin (a reused port) goes before this one's loads.
        if (c.project && claimProjectState(c.project)) return window.location.reload();
        if (!live) return;
        // A draft renamed on Home (#1258) is shown by its name; the project key above stays the folder's.
        store
          .getState()
          .mirror({ project: c.draftName ?? c.project ?? null, facts: { ...facts(), framework: c.framework ?? null, styling: c.styling ?? null } });
        // The project popover's Switch to and Home's other projects: the launcher's recent projects (#1087).
        void loadRecent({ name: c.project ?? null, root: c.root }).then((recent) => live && store.getState().mirror({ recent }));
      },
      () => undefined,
    );
    api.getSetup?.().then(
      (s) => {
        if (!live) return;
        store.getState().mirror({ facts: { ...facts(), agent: s.agent || null } });
        // The composer's connected state (#609) comes from this one request, not a second one of its own.
        setAgentSetup({ agent: s.agent, signIn: s.signIn });
        // Setup notices (SF-6): the screenshot browser downloading or missing.
        store.getState().mirror({ banners: { ...store.getState().banners, setup: setupNotices(s)[0]?.text ?? null } });
      },
      () => undefined,
    );
    api.getWorkspaces?.().then(
      (w) => live && store.getState().mirror({ client: clientOf(w) }),
      () => undefined,
    );
    void resolveAppUrl(api, query).then(
      (url) =>
        live &&
        store
          .getState()
          .mirror({ app: url ? { state: "running", url } : { state: "none", url: null }, facts: { ...facts(), devServer: url ? hostOf(url) : null } }),
    );
    return () => {
      live = false;
    };
  }, [api, query, store]);

  // SH-8: the mark winds while an agent works. No run feed reaches this host until the protocol client (#18), so it
  // listens for `inspa:agent` window events ({ detail: "working" | "idle" }) that whatever runs an agent here sends.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<unknown>).detail;
      if (d === "working" || d === "idle") store.getState().mirror({ agent: d });
    };
    window.addEventListener(AGENT_EVENT, on);
    return () => window.removeEventListener(AGENT_EVENT, on);
  }, [store]);

  useEffect(() => {
    if (!api.getSession) return;
    let live = true;
    const read = () => {
      if (document.visibilityState === "hidden") return;
      api.getSession!().then(
        (s) => live && store.getState().mirror(stepsOf(s)),
        () => undefined,
      );
    };
    read();
    const t = setInterval(read, SESSION_POLL_MS);
    document.addEventListener("visibilitychange", read);
    window.addEventListener("focus", read);
    return () => {
      live = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", read);
      window.removeEventListener("focus", read);
    };
  }, [api, store]);

  // V3-11 SF-8 (#1432): the app's dev server stopping, and inspa itself going away, reach the island and the banner.
  useAppStatusFeed(store, SESSION_POLL_MS);

  // Depth follows the file (Decisions › "Files, not modes"; E14 SY-3): a canvas linked to a repo is a repo file,
  // any other a draft. The daemon reports the fact (GET /api/drafts/file); nobody picks it.
  const [depth, setDepth] = useState<Depth>("repo");
  useEffect(() => {
    let live = true;
    readRepoLinked().then(
      (linked) => live && linked !== null && setDepth(linked ? "repo" : "draft"),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  const presence = usePeople(room ?? presenceRoom());
  useEffect(() => store.getState().mirror(peopleOf(presence)), [presence, store]);
  // A new version of inspa is ready (SF-6, the lowest banner): the desktop shell's word (hostUpdate.ts).
  useEffect(
    () =>
      watchUpdateReady((updateReady) => {
        if (!!store.getState().banners?.updateReady !== updateReady) store.getState().mirror({ banners: { ...store.getState().banners, updateReady } });
      }),
    [store],
  );
  // The room's relay is down (SF-6): edits stay saved here. Signed out or no workspace is not an outage.
  useEffect(() => {
    const relayLost = presence.off?.reason === "error";
    if (!!store.getState().banners?.relayLost !== relayLost) store.getState().mirror({ banners: { ...store.getState().banners, relayLost } });
  }, [presence.off, store]);

  // A draft file's failed run tries one fix by itself first (E11 RN-10 Simple); the controller reads the depth live.
  const depthRef = useRef(depth);
  depthRef.current = depth;
  const draftFile = useCallback(() => depthRef.current === "draft", []);
  const runs = useHostRuns(api, store, doc, draftFile);
  // A run that lands is a new step: History's count and Send to dev take it as the card says Landed (E11, SH-17).
  useEffect(() => {
    if (!api.getSession) return;
    let live = true;
    const stop = watchLandings(runs.store, () =>
      api.getSession!().then(
        (s) => live && store.getState().mirror(stepsOf(s)),
        () => undefined,
      ),
    );
    return () => {
      live = false;
      stop();
    };
  }, [api, runs.store, store]);
  // The composer (#609, CM-10): prompts into the runs queue while an agent is connected, and the @ list's tokens.
  // "Check again" after signing in: read the setup fresh (GET /api/setup) and let the composer connect.
  const recheckAgent = useCallback(
    () =>
      void api.getSetup?.().then(
        (r) => setAgentSetup({ agent: r.agent, signIn: r.signIn }),
        () => undefined,
      ),
    [api],
  );
  const composer = useHostComposer(api, doc, runs, agentSetup, recheckAgent);

  const pages = usePagesHost(api, doc, query);
  useHostConnectors(doc);
  useBranchFacts(store);
  const toLauncher = (intent: LauncherIntent) =>
    requestLauncher().then(
      (url) => go(launcherLink(url, intent)),
      () => undefined,
    );
  const chooseFolder = async () => {
    const pick = nativeFolderPicker();
    const folder = pick ? await pick().catch(() => null) : null;
    // Cancelled native dialog: stay here. No dialog (a browser): the launcher's folder field, focused.
    if (pick && !folder) return;
    await toLauncher(folder ? { open: folder } : { focus: "open" });
  };
  const commands = useMemo<EditorCommands>(
    () => ({
      home: () => {
        requestLauncher().then(go, () => undefined);
      },
      // Projects live in the launcher (recents, open a folder, new project): the project popover, Home's
      // "Start something new" and another project's design all go there. This project's own design opens in place.
      // Opening another project asks for a folder: the desktop shell's native dialog, else the launcher's folder field.
      // The chosen folder is opened by the launcher fresh (its own session for that folder); nothing remembered is reused.
      // A recent project (its id is its folder) opens through the launcher; no id asks for a folder.
      switchProject: (id) => (id ? void toLauncher({ open: id }) : void chooseFolder()),
      openFolder: (folder) => (folder?.path ? void toLauncher({ open: folder.path }) : void chooseFolder()),
      // Start something new is a new project (its own folder and session): the launcher's New project screen.
      startNew: (kind) => void (kind === "open" ? chooseFolder() : toLauncher(kind === "blank" || kind === "prompt" ? { focus: "new", draft: kind } : null)),
      // A draft (#1182) is its own folder (HomeDraft.project is its path): the launcher opens that folder.
      openItem: (item) => {
        if (item.kind === "draft") void toLauncher({ open: item.project });
        // Another project's design: a recent project's id is its folder, which the launcher opens.
        else if (item.project !== store.getState().project) void toLauncher(isFolderPath(item.project) ? { open: item.project } : { focus: "recent" });
      },
      // Presence: your pointer on the canvas goes to the room (E13 PP-2); following a person toggles (PP-4).
      pointer: (at) => (room ?? presenceRoom()).pointer(at ? { x: at.x, y: at.y } : null),
      follow: (id) => store.getState().mirror({ following: store.getState().following === id ? null : id }),
      unfollow: () => store.getState().mirror({ following: null }),
      // Presence: the screen you are on and the element you picked, for their selection outline on your screen (PP-3).
      where: (route, focus) => (room ?? presenceRoom()).where(route, focus ? { src: focus.src, label: focus.label ?? "" } : null),
      copyPreviewUrl: () => {
        const url = store.getState().app.url;
        if (url) void navigator.clipboard?.writeText(url).catch(() => undefined);
      },
      // Share › Snapshot link (FR-17) over /api/share/snapshot.
      ...shareCommands(),
      ...cloudShareCommands(api),
      // Home (C02): folders and context over #595's routes.
      ...homeCommands(store),
      // The Decisions panel (PN-10, #687): every pick over #657's /api/decisions.
      ...decisionsCommands(),
      // The Library, Checks and Comments panels, and Layers' reorder (#741, #548).
      ...panelsCommands(api),
      // The Design system sheet: live variant grids, Add to canvas, one-click fixes.
      ...systemCommands(api, doc, store),
      // Canvas notes (FR-16): the layout's Scratch notes.
      ...notesCommands(api, doc),
      // SF-8: an image dropped on empty canvas is a layout picture, stored outside the repo.
      ...imageNoteCommand(api, doc, () => doc.getState().frames),
      ...flowsCommands(api, doc),
      ...pages,
      ...composer,
      // Settings › Connections (C10) and History / the session menu (SH-11, SH-12) over the daemon.
      ...connectionsCommands(api),
      // Settings › Agents › Client (#278): the island, its popover and the Agents rows follow the pick.
      ...clientCommands(api, (patch) => store.getState().mirror(patch)),
      ...sessionCommands(api, store),
      ...sessionViewCommands(api, store),
      ...leftoverCommands(api, store),
      ...handoffCommands(api, store),
      // Export ▾ on an HTML/CSS project (C07): only the targets the server serves.
      ...exportCommands({ project: () => store.getState().project }),
      // Export as PNG and the Changed chip's before shots (E12, E04).
      ...toolsCommands(api, store),
      // The inspector's Design tab (#547): the project's tokens, and a field's write as a direct style edit.
      ...(api.getTokens ? { getTokens: () => designTokens(api) } : {}),
      // IN-5 Props: the instance's props from its types and its call site, each edit a direct prop edit.
      ...propsCommands(api),
      // The inspector's actions (Add label, Reset element, Create component, Detach) and the Code tab's diff.
      ...inspectorCommands(api),
      // IN-2 and E05's Go to source: a file and line opened in the editor app.
      ...sourceCommands(),
      // IN-4 Applies to: Component's count, the component's uses across the app.
      ...(api.usages ? { getUses: (component: string) => api.usages!(component) } : {}),
      ...(api.styleEdit || api.tailwindEdit
        ? {
            writeStyle: (req: DesignWrite) => writeDesign(api, store.getState().facts.styling, req),
          }
        : {}),
    }),
    [go, store, api, composer, doc, pages],
  );

  const base = useHostStates(useHostViewports(useHostFrameMenu(useHostFrames(api, doc), doc), api, doc), api, doc);
  // Drafts (#838, #446): screen drafts' takes with Pick, and the explore drafts as frames with Make it real.
  const appUrl = useCallback(() => resolveAppUrl(api, query), [api, query]);
  // RN-8: the options that lost a pick are on the canvas only while Screens › Drafts (or Explore) is on.
  const [showRejected, setShowRejected] = useState(false);
  const refreshDrafts = useHostDrafts(api, doc, base.store, appUrl, showRejected);
  // SR-6 (#1517): Undo of a Make it real puts the draft back where the live screen was; Redo makes it live again.
  useMadeRealUndo(api, doc, base.store, store, appUrl, refreshDrafts);
  const drafted = useMemo(
    () => ({ ...base, commands: { ...base.commands, ...draftCommands(base.store, refreshDrafts, api, base.commands, { doc, appUrl }) } }),
    [base, refreshDrafts, api, doc, appUrl],
  );
  const ops = useHostFrameOps(drafted, api, doc, store, appUrl, refreshDrafts);
  const frames = ops.frames;
  useEffect(() => void readSampleData(), []);
  // A project started from a prompt opens with `?build=<prompt>` (launcher/Launcher.tsx withBuild): it becomes the
  // first composer prompt, ready to send, once. The address loses it so a reload does not put it back.
  useEffect(() => {
    const text = new URLSearchParams(query).get("build")?.trim();
    if (!text) return;
    let tries = 0;
    const t = setInterval(() => {
      if (compose({ text }) || ++tries > 40) {
        clearInterval(t);
        try {
          const u = new URL(window.location.href);
          u.searchParams.delete("build");
          window.history.replaceState(null, "", u);
        } catch {
          // no address to tidy
        }
      }
    }, 250);
    return () => clearInterval(t);
  }, [query]);
  // Home › From a prompt (#1195): `?drafts=<prompt>` starts the first run by itself, drafts only, once.
  const firstDrafts = useRef<string | null>(null);
  useEffect(() => {
    const text = firstDraftsPrompt(query);
    if (!text || firstDrafts.current === text) return;
    firstDrafts.current = text;
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete(FIRST_DRAFTS_PARAM);
      window.history.replaceState(null, "", u);
    } catch {
      // no address to tidy
    }
    void startFirstDrafts(api, runs.store, text, { refresh: refreshDrafts, place: (made) => placeFirstDraft(api, doc, base.store, appUrl, made) });
  }, [query]);
  const imports = useMemo(() => importCommands(refreshDrafts, go), [refreshDrafts, go]);
  const editorCommands = useMemo(
    () => ({
      ...commands,
      ...imports,
      ...ops.commands,
      showRejected: setShowRejected,
      // DX-12: Screens › Explore › Earlier explorations › Bring back.
      bringBackExploration: (key: string) => bringBackExploration(key, refreshDrafts),
    }),
    [commands, imports, ops.commands, refreshDrafts],
  );
  useHostFrameStatus(frames.store);
  useHostBuildState(frames.store, store);
  useHostDataGaps();
  useHostFrameUpdates(frames.store);
  // FR-8 Simple: on a draft file a crashed frame gets one fix by itself before the card asks the designer.
  useHostFrameFix(frames.store, runs.store, frames.commands?.fixError, depth === "draft", agentConnected(agentSetup));
  const snapshots = useMemo(() => snapshotsFor(query, doc, frames.store), [query, doc, frames.store]);
  const breakpoints = useBreakpoints(api);
  const overlay = useHostEdits(api, doc, useHostMeasure(api, useHostLocks(api)));
  // Cloud UI slots (#953): the signed bundle on a paid sign-in; no prop at all while this build has no Cloud key.
  const cloud = useCloudHost(api);

  return (
    <Editor
      depth={depth}
      session={store}
      doc={doc}
      commands={editorCommands}
      frames={frames}
      snapshots={snapshots}
      breakpoints={breakpoints}
      runs={runs}
      overlay={overlay}
      {...(cloud ? { cloud } : {})}
    />
  );
}

/**
 * The widths the project's CSS declares (`GET /api/breakpoints`), once, for the inspector's scope chip (IN-3, #545).
 * Undefined until they arrive or when the API can't say: the chip then uses Tailwind's default screens.
 */
function useBreakpoints(api: InspaApi): readonly number[] | undefined {
  const [widths, setWidths] = useState<readonly number[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    api.getBreakpoints?.("").then(
      (info) => live && setWidths(info.breakpoints.map((b) => b.width)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);
  return widths;
}
