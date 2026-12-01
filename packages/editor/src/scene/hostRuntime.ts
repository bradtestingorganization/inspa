/**
 * The draft host's side of the postMessage protocol (DR-7, `@inspa/protocol` scene-host): it takes `init`, `patch` and
 * `select` from its parent window only, applies them to the store, and answers `ready`, `applied` and `pick`. Anything
 * else, or a version it doesn't know, is ignored.
 */
import { DRAFT_HOST_VERSION, DraftToHostMessageSchema, type DraftToEditorMessage, sceneFromJson } from "@inspa/protocol";
import type { HostStore } from "./hostStore.js";

/** The parts of a window the host uses, so a test can stand in for it. */
export interface HostWindow {
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  addEventListener(type: "message", listener: (e: { data: unknown; source: unknown }) => void): void;
  removeEventListener(type: "message", listener: (e: { data: unknown; source: unknown }) => void): void;
  document: {
    addEventListener(type: "pointerdown", l: (e: PointerEvent) => void): void;
    removeEventListener(type: "pointerdown", l: (e: PointerEvent) => void): void;
  };
}

/** Starts listening and tells the parent it is ready; returns a function that stops. */
export function connectHost(store: HostStore, win: HostWindow): () => void {
  const send = (m: DraftToEditorMessage) => win.parent.postMessage(m, "*"); // the host's origin is opaque (sandbox), so no name to give
  let applied = -1;
  let error: string | undefined;
  let flushing = false;
  // One `applied` per tick however many patches arrived in it.
  const flush = () => {
    if (flushing) return;
    flushing = true;
    queueMicrotask(() => {
      flushing = false;
      send({ type: "inspa:draft-applied", host: DRAFT_HOST_VERSION, seq: applied, ...(error ? { error } : {}) });
      error = undefined;
    });
  };
  const onMessage = (e: { data: unknown; source: unknown }) => {
    if (e.source !== win.parent) return;
    const m = DraftToHostMessageSchema.safeParse(e.data);
    if (!m.success) return;
    switch (m.data.type) {
      case "inspa:draft-init":
        try {
          store.load(sceneFromJson(m.data.scene));
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }
        store.select(m.data.selection);
        if (m.data.tokens) store.setTokens(m.data.tokens);
        applied = 0;
        flush();
        break;
      case "inspa:draft-patch": {
        const err = store.patch(m.data.ops);
        applied = m.data.seq;
        if (err) error = err;
        flush();
        break;
      }
      case "inspa:draft-select":
        store.select(m.data.ids);
    }
  };
  const onPointer = (e: PointerEvent) => {
    const hit = (e.target as Element | null)?.closest?.("[data-layer]");
    send({ type: "inspa:draft-pick", host: DRAFT_HOST_VERSION, id: hit?.getAttribute("data-layer") ?? null, additive: e.shiftKey || undefined });
  };
  win.addEventListener("message", onMessage);
  win.document.addEventListener("pointerdown", onPointer);
  send({ type: "inspa:draft-ready", host: DRAFT_HOST_VERSION });
  return () => {
    win.removeEventListener("message", onMessage);
    win.document.removeEventListener("pointerdown", onPointer);
  };
}
