/**
 * Who else is in the editor (Ink v8, ui-revamp §12.14). The inspa server relays Inspa Cloud's editor-presence room
 * for this project (`GET /api/presence`, an event stream; `POST /api/presence`). One connection per tab
 * (`presenceRoom`), shared by the canvas home and the editor, keeps the people in the room and tells it where you are:
 * the screen's route (none on the canvas), the selected element, and your pointer over the page. In the editor,
 * `usePresenceFrames` draws the others' pointers and selections on the frame when they are on the same screen
 * (`inspa:peer-cursors`, `inspa:peer-selections`: the overlay's presence layer) and forwards your pointer.
 *
 * Signed out of Cloud, or no workspace: nobody is shown and the room tries again later (one request that ends at once).
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PROTOCOL_VERSION, type PeerCursor, type PeerSelection, type PointerCursor, type UiToOverlayMessage } from "../protocol.js";
import type { FrameReadyHandler, MessageHandlers } from "./dispatch.js";

export interface Peer {
  id: string;
  name: string;
  color: string;
  cursor: PointerCursor | null;
  view?: { url: string; scrollX: number; scrollY: number } | null;
  focus?: { src: string; label: string } | null;
}

export interface PresenceState {
  peers: readonly Peer[];
  you: { id: string; name: string; color: string } | null;
  off: { reason: string; message: string } | null;
  room: { project: string; workspace: string } | null;
  /** When each peer's pointer last moved (ms). */
  moved: ReadonlyMap<string, number>;
  idleMs: number;
}

const RETRY_MS: Record<string, number> = { "signed-out": 60_000, "no-workspace": 60_000, error: 15_000 };
const EMPTY: PresenceState = { peers: [], you: null, off: null, room: null, moved: new Map(), idleMs: 10_000 };

export interface PresenceRoomDeps {
  EventSource?: typeof EventSource | undefined;
  post?: (body: unknown) => Promise<number>;
}

/** One room connection: subscribe to start it, unsubscribe the last listener to close it. */
export function createPresenceRoom(deps: PresenceRoomDeps = {}) {
  const ES = deps.EventSource ?? (typeof EventSource === "undefined" ? undefined : EventSource);
  const post =
    deps.post ??
    ((body: unknown) =>
      fetch("/api/presence", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(
        (r) => r.status,
        () => 0,
      ));
  let state = EMPTY;
  const listeners = new Set<() => void>();
  let relay: string | null = null;
  let es: EventSource | null = null;
  let beat: ReturnType<typeof setInterval> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let here: { view: { url: string; scrollX: number; scrollY: number } | null; focus: Peer["focus"] } = { view: null, focus: null };

  const set = (patch: Partial<PresenceState>) => {
    state = { ...state, ...patch };
    for (const l of listeners) l();
  };
  const send = (patch: Record<string, unknown>) => {
    if (!relay) return;
    void post({ relay, ...patch }).then((status) => {
      if (status === 410) reconnect(0);
    });
  };
  const upsert = (m: Peer) => {
    const moved = new Map(state.moved);
    if (m.cursor) moved.set(m.id, Date.now());
    const peers = state.peers.some((p) => p.id === m.id) ? state.peers.map((p) => (p.id === m.id ? m : p)) : [...state.peers, m];
    set({ peers, moved });
  };
  const close = () => {
    es?.close();
    es = null;
    relay = null;
    if (beat) clearInterval(beat);
    if (retry) clearTimeout(retry);
    beat = retry = undefined;
  };
  const reconnect = (wait: number) => {
    close();
    set({ peers: [], you: null });
    if (listeners.size) retry = setTimeout(open, wait);
  };
  function open() {
    if (!ES || es) return;
    const source = new ES("/api/presence");
    es = source;
    const data = (e: Event) => JSON.parse((e as MessageEvent<string>).data) as Record<string, unknown>;
    source.addEventListener("hello", (e) => {
      const d = data(e) as { relay: string; you: Peer; members: Peer[]; heartbeatMs?: number; idleMs?: number; project: string; workspace: string };
      relay = d.relay;
      const moved = new Map<string, number>();
      for (const m of d.members) if (m.cursor) moved.set(m.id, Date.now());
      set({
        you: { id: d.you.id, name: d.you.name, color: d.you.color },
        room: { project: d.project, workspace: d.workspace },
        off: null,
        peers: d.members,
        moved,
        idleMs: d.idleMs ?? 10_000,
      });
      send({ view: here.view, focus: here.focus });
      if (beat) clearInterval(beat);
      beat = setInterval(() => send({}), Math.max(2000, d.heartbeatMs ?? 10_000));
    });
    source.addEventListener("join", (e) => upsert((data(e) as { member: Peer }).member));
    source.addEventListener("update", (e) => upsert((data(e) as { member: Peer }).member));
    source.addEventListener("leave", (e) => {
      const id = (data(e) as { id: string }).id;
      set({ peers: state.peers.filter((p) => p.id !== id) });
    });
    source.addEventListener("off", (e) => {
      const d = data(e) as { reason: string; message: string };
      set({ off: d });
      reconnect(RETRY_MS[d.reason] ?? RETRY_MS.error!);
    });
    source.onerror = () => {
      if (source.readyState === 2) reconnect(RETRY_MS.error!);
    };
  }

  return {
    subscribe(l: () => void) {
      listeners.add(l);
      if (listeners.size === 1) open();
      return () => {
        listeners.delete(l);
        if (!listeners.size) close();
      };
    },
    get: () => state,
    /** Where you are: the app route on the frame (null on the canvas), and what you have selected. */
    where(view: string | null, focus: Peer["focus"]) {
      const v = view ? { url: view, scrollX: 0, scrollY: 0 } : null;
      const changedView = v?.url !== here.view?.url;
      const changedFocus = `${focus?.src}|${focus?.label}` !== `${here.focus?.src}|${here.focus?.label}`;
      here = { view: v, focus };
      if (changedView || changedFocus) send({ ...(changedView ? { view: v, cursor: null } : {}), ...(changedFocus ? { focus } : {}) });
    },
    pointer(cursor: PointerCursor | null) {
      send({ cursor });
    },
  };
}

export type PresenceRoom = ReturnType<typeof createPresenceRoom>;

let shared: PresenceRoom | null = null;
/** This tab's room (created on first use). */
export function presenceRoom(): PresenceRoom {
  return (shared ??= createPresenceRoom());
}

/** The room's state; `room` defaults to this tab's. */
export function usePeople(room: PresenceRoom = presenceRoom()): PresenceState {
  return useSyncExternalStore(room.subscribe, room.get, () => EMPTY);
}

/** Tell the room where you are, as long as the calling component is shown. */
export function useWhere(route: string | null, focus: Peer["focus"], room: PresenceRoom = presenceRoom()): void {
  const focusKey = focus ? `${focus.src}|${focus.label}` : "";
  const ref = useRef(focus);
  ref.current = focus;
  useEffect(() => room.where(route, ref.current ?? null), [room, route, focusKey]);
}

/** People by the route they are on. */
export function byRoute(peers: readonly Peer[]): Map<string, Peer[]> {
  const map = new Map<string, Peer[]>();
  for (const p of peers) if (p.view?.url) map.set(p.view.url, [...(map.get(p.view.url) ?? []), p]);
  return map;
}

export interface UsePresenceFramesArgs {
  route: string | null;
  focus: Peer["focus"];
  broadcast: (msg: UiToOverlayMessage) => void;
  sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void;
  room?: PresenceRoom;
}

/**
 * What the people on `route` have selected, for the frame (#175, the master doc's C08 / PP-3): one per peer whose focus
 * is on this screen, in their colour, the chip naming their component. Nobody on the canvas (`route` null) is drawn.
 */
export function peerSelections(peers: readonly Peer[], route: string | null): PeerSelection[] {
  if (!route) return [];
  const out: PeerSelection[] = [];
  for (const p of peers) {
    const focus = p.focus;
    if (p.view?.url !== route || !focus || typeof focus.src !== "string" || !focus.src) continue;
    out.push({ id: p.id, name: p.name, color: p.color, src: focus.src, ...(typeof focus.label === "string" && focus.label ? { label: focus.label } : {}) });
  }
  return out;
}

/**
 * The editor's part: where you are, the others' pointers and selections on the frame, and your pointer forwarded (at
 * most ~12 a second).
 */
export function usePresenceFrames({ route, focus, broadcast, sendTo, room = presenceRoom() }: UsePresenceFramesArgs) {
  const people = usePeople(room);
  useWhere(route, focus, room);
  const [tick, setTick] = useState(0);
  const anyCursor = people.peers.some((p) => p.cursor);
  useEffect(() => {
    if (!anyCursor) return;
    const t = setInterval(() => setTick((n) => n + 1), 2000);
    return () => clearInterval(t);
  }, [anyCursor]);
  const cursors = useMemo<PeerCursor[]>(() => {
    const now = Date.now();
    return people.peers
      .filter((p) => p.cursor && route && p.view?.url === route && now - (people.moved.get(p.id) ?? 0) < people.idleMs)
      .map((p) => ({ id: p.id, name: p.name, color: p.color, ...p.cursor! }));
  }, [people, route, tick]);
  const cursorKey = JSON.stringify(cursors);
  const cursorMsg = useMemo<UiToOverlayMessage>(() => ({ type: "inspa:peer-cursors", version: PROTOCOL_VERSION, cursors }), [cursorKey]);
  const cursorRef = useRef(cursorMsg);
  cursorRef.current = cursorMsg;
  const watching = !!people.you;
  const selections = useMemo(() => peerSelections(people.peers, route), [people.peers, route]);
  const selectionKey = JSON.stringify(selections);
  const selectionMsg = useMemo<UiToOverlayMessage>(() => ({ type: "inspa:peer-selections", version: PROTOCOL_VERSION, selections }), [selectionKey]);
  const selectionRef = useRef(selectionMsg);
  selectionRef.current = selectionMsg;
  useEffect(() => broadcast(cursorMsg), [cursorMsg, broadcast]);
  useEffect(() => broadcast(selectionMsg), [selectionMsg, broadcast]);
  useEffect(() => broadcast({ type: "inspa:watch-pointer", version: PROTOCOL_VERSION, on: watching }), [watching, broadcast]);
  const onFrameReady: FrameReadyHandler = ({ source }) => {
    if (!watching) return;
    sendTo(source, { type: "inspa:watch-pointer", version: PROTOCOL_VERSION, on: true });
    sendTo(source, cursorRef.current);
    sendTo(source, selectionRef.current);
  };
  const last = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onAnyFrameMessage: MessageHandlers = {
    "inspa:pointer": (msg) => {
      if (pending.current) clearTimeout(pending.current);
      const go = () => {
        last.current = Date.now();
        pending.current = null;
        room.pointer(msg.cursor);
      };
      const wait = 80 - (Date.now() - last.current);
      if (wait <= 0) go();
      else pending.current = setTimeout(go, wait);
    },
  };
  return { people, onAnyFrameMessage, onFrameReady };
}
