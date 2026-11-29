/**
 * The host of the new editor (#312): mounts @inspa/editor in place of the classic shell and feeds its session store
 * from the local API, which is all the daemon offers the editor until the protocol client and its events land (#18).
 * It reads the project's name and app (`/api/config`), the session's steps (`/api/session`, again every few seconds
 * while the tab is visible and whenever it comes back to it) and who is here (the presence room), and turns the
 * editor's commands into the calls they stand for. The editor itself reads none of this API.
 *
 * Styles: the classic sheet (styles.css) is loaded too, because main.tsx imports Home statically, so the new editor
 * must not lean on it or be broken by it. The editor brings the tokens and the kit's islands, and this host adds the
 * kit's controls (kit.css, the buttons and avatars the islands hold) with the Ink aliases they use.
 */
import { createSessionStore, Editor, type EditorCommands, type Person, type SessionData, type SessionStore, type Step } from "@inspa/editor";
import { useEffect, useMemo, useState } from "react";
import "../tokens.css";
import "../kit.css";
import { createApi, resolveAppUrl, type InspaApi, type SessionInfo } from "../api.js";
import { presenceRoom, usePeople, type PresenceRoom, type PresenceState } from "../app/usePresence.js";
import { stepTitle } from "../History.js";
import { requestLauncher } from "../shell/InspaHome.js";
import { withoutEditorParam, writeNewEditorSetting } from "./flag.js";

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
}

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

/** The session's steps as the editor's History shows them (step 0, the session's start, is not a step). */
export function stepsOf(session: SessionInfo | null): Pick<SessionData, "steps" | "cur" | "session" | "handoff"> {
  if (!session) return { steps: [], cur: 0, session: null, handoff: { ready: 0, available: false } };
  const steps: Step[] = session.steps
    .filter((s) => s.n > 0)
    .map((s) => ({ n: s.n, label: stepTitle(s), ...(s.route ? { route: s.route } : {}) }));
  return { steps, cur: session.cur, session: session.name || null, handoff: { ready: session.cur, available: true } };
}

/** The presence room as the editor's people: you first, then the others, in the kit's four colours by order. */
export function peopleOf(presence: PresenceState): Pick<SessionData, "you" | "people"> {
  const you: Person | null = presence.you ? { id: presence.you.id, name: presence.you.name } : null;
  return { you, people: presence.peers.map((p) => ({ id: p.id, name: p.name })) };
}

export function EditorHost({ api: apiProp, search, go = (url) => window.location.assign(url), room, store: storeProp }: EditorHostProps) {
  const api = useMemo(() => apiProp ?? createApi(), [apiProp]);
  const [own] = useState(() => storeProp ?? createSessionStore());
  const store = storeProp ?? own;
  const query = search ?? window.location.search;

  useEffect(() => {
    let live = true;
    const facts = () => store.getState().facts;
    api.getConfig?.().then(
      (c) => live && store.getState().mirror({ project: c.project ?? null, facts: { ...facts(), framework: c.framework ?? null, styling: c.styling ?? null } }),
      () => undefined,
    );
    api.getSetup?.().then(
      (s) => live && store.getState().mirror({ facts: { ...facts(), agent: s.agent || null } }),
      () => undefined,
    );
    void resolveAppUrl(api, query).then(
      (url) =>
        live &&
        store.getState().mirror({ app: url ? { state: "running", url } : { state: "none", url: null }, facts: { ...facts(), devServer: url ? hostOf(url) : null } }),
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

  const presence = usePeople(room ?? presenceRoom());
  useEffect(() => store.getState().mirror(peopleOf(presence)), [presence, store]);

  const commands = useMemo<EditorCommands>(
    () => ({
      home: () => {
        requestLauncher().then(go, () => undefined);
      },
      classic: () => {
        writeNewEditorSetting(false);
        go(withoutEditorParam(window.location.href));
      },
      copyPreviewUrl: () => {
        const url = store.getState().app.url;
        if (url) void navigator.clipboard?.writeText(url).catch(() => undefined);
      },
    }),
    [go, store],
  );

  return <Editor session={store} commands={commands} />;
}
