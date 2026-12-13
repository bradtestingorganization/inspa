/**
 * The mark's menu and the session chip's last verbs for editor 2: What's new, Send feedback, Quit (desktop app only),
 * Catch up with main (`POST /api/session/catch-up`), the Sessions overview cards and their actions, and the branch
 * facts (`GET /api/session/branch`) the chip's "N behind" and conflict colour read.
 */
import { useEffect } from "react";
import { toast, type EditorCommands, type FeedbackReportView, type SessionStore } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import { stepsOf } from "./EditorHost.js";

const REPO = "https://github.com/bradtestingorganization/inspa";

interface TauriWindow {
  __TAURI__?: { window?: { getCurrentWindow?: () => { close: () => Promise<void> } } };
}

const open = (url: string) => void window.open(url, "_blank", "noopener");

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(path);
  const out = (await r.json()) as T & { error?: string };
  if (!r.ok) throw new Error(out.error ?? `${path} answered ${r.status}`);
  return out;
}

async function readBranch(store: SessionStore) {
  try {
    const r = await fetch("/api/session/branch");
    if (!r.ok) return;
    const b = (await r.json()) as { branch?: string | null; from: string | null; behind: number; conflict: boolean };
    const name = typeof b.branch === "string" && b.branch ? b.branch : null;
    const was = store.getState().branch;
    if ((was.name ?? null) !== name || was.from !== b.from || was.behind !== b.behind || was.conflict !== b.conflict)
      store.getState().mirror({ branch: { name, from: b.from, behind: b.behind, conflict: b.conflict } });
  } catch {
    /* the chip keeps what it had */
  }
}

/** Keeps `branch` (behind main, conflict) in the session mirror: on load, on focus and when a step lands. */
export function useBranchFacts(store: SessionStore): void {
  useEffect(() => {
    void readBranch(store);
    const t = setInterval(() => void readBranch(store), 30_000);
    const again = () => void readBranch(store);
    window.addEventListener("focus", again);
    const off = store.subscribe((s, prev) => {
      if (s.cur !== prev.cur) again();
    });
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", again);
      off();
    };
  }, [store]);
}

export function leftoverCommands(
  api: InspaApi,
  store: SessionStore,
): Pick<EditorCommands, "whatsNew" | "feedback" | "loadFeedback" | "loadCrash" | "openFeedback" | "quit" | "catchUp" | "sessionCards" | "sessionAct"> {
  const closeWindow = (window as unknown as TauriWindow).__TAURI__?.window?.getCurrentWindow;
  return {
    whatsNew: () => open(`${REPO}/releases`),
    feedback: () => open(`${REPO}/issues/new`),
    // FB-2 (#1535): the editor's Send feedback sheet reads the daemon's redacted report (FB-1) and opens the issue link
    // only on the person's click. Nothing else leaves the machine.
    loadFeedback: () => getJson<FeedbackReportView>("/api/feedback"),
    loadCrash: async () => (await getJson<{ crash: FeedbackReportView | null }>("/api/feedback/crash")).crash,
    openFeedback: async (title, body) => {
      // Opened before the wait, inside the click, so a browser does not block it as a popup; pointed at the link after.
      const tab = window.open("about:blank", "_blank");
      try {
        // inspa gone (the daemon-lost banner's Send report): no daemon to build the link, so the browser builds it from
        // what the sheet shows, which is the person's words and diagnostics the daemon already redacted, if any.
        const r = await fetch("/api/feedback/url", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title, body }),
        }).catch(() => null);
        if (!r) {
          const url = `${REPO}/issues/new?${new URLSearchParams({ title, body: body.slice(0, 6000) }).toString()}`;
          if (tab) {
            tab.opener = null;
            tab.location.href = url;
          } else open(url);
          return;
        }
        const out = (await r.json()) as { url?: string; clipboard?: string | null; error?: string };
        if (!r.ok || !out.url) throw new Error(out.error ?? `inspa could not build the link (${r.status})`);
        // FB-3's length guard: diagnostics too long for a link come back as `clipboard`, and the form's diagnostics box
        // says to paste them. Copied here, still inside the person's click, before the tab is pointed at the form.
        let copied = false;
        if (typeof out.clipboard === "string" && out.clipboard) {
          copied = await navigator.clipboard.writeText(out.clipboard).then(
            () => true,
            () => false,
          );
        }
        if (tab) {
          tab.opener = null;
          tab.location.href = out.url;
        } else open(out.url);
        return { copied };
      } catch (e) {
        tab?.close();
        throw e;
      }
    },
    // Only the desktop app has a window to close; in a browser tab the menu leaves Quit out.
    ...(closeWindow ? { quit: () => void closeWindow().close() } : {}),
    catchUp: async () => {
      try {
        const r = await fetch("/api/session/catch-up", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        const body = (await r.json().catch(() => ({}))) as { error?: string };
        if (!r.ok) throw new Error(body.error ?? "Couldn't catch up with main");
        toast("Caught up with main");
      } catch (e) {
        toast(e instanceof Error ? e.message : "Couldn't catch up with main");
      }
      await readBranch(store);
    },
    ...(api.sessionCards
      ? {
          sessionCards: async () =>
            (await api.sessionCards!()).map((c) => ({
              id: c.id,
              name: c.name,
              current: c.current,
              changes: c.changes,
              screens: c.screens,
              label: c.label,
              status: c.status,
              openable: c.openable,
              changedSinceHandoff: c.changedSinceHandoff,
              ...(c.check ? { check: c.check } : {}),
              ...(c.pr ? { pr: { number: c.pr.number, ...(c.pr.title ? { title: c.pr.title } : {}) } } : {}),
            })),
          sessionAct: async (action: "switch" | "rename" | "fork" | "discard", id: string, name?: string) => {
            const r = await api.sessionAction!(action, { id, ...(name ? { name } : {}) });
            store.getState().mirror(stepsOf(r.session));
          },
        }
      : {}),
  };
}
