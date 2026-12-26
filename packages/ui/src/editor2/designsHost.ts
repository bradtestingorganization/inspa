/**
 * Designs for the editor (`/api/designs`, protocol `commands/designs.ts`). The daemon answers every route for the open
 * design, so another one open means everything this page holds is another app's: the page loads again. The one switch
 * that keeps the page is the first change on the original app, which the daemon puts in a new design: the frames only
 * move to that design's app.
 *
 * In a tab of Inspa's window ({@link TabLink}) another design opens in a tab of its own, and this page stays as it is.
 */
import { LIBRARY, ORIGINAL_APP, TAB_HEADER, type Design, type DesignComparison, type DesignsList, type DesignUpdates, type PutInPlan } from "@inspa/protocol";
import { toast, type DesignCommands, type DocStore, type SessionStore } from "@inspa/editor";
import { useEffect } from "react";
import { createApi, type InspaApi } from "../api.js";
import { createHttp } from "../api/http.js";
import { IN_LIBRARY, newTabId, type TabLink } from "../shell/tabLink.js";
import { saved } from "./hostInspector.js";

/** The event socket closed: the daemon closes it when another design opens. */
export const EVENTS_CLOSED = "inspa:events-closed";

/** This page asked for another design, and loads again once it is open. */
let leaving = false;

/** What to say once the page has loaded again. */
const SAID_KEY = "inspa.said";

const http = createHttp("", (...a) => fetch(...a));

const read = () => http.call<DesignsList>("/api/designs");

/** `src` on the app at `to`, when it is on the app at `from`. */
export function movedSrc(src: string | null | undefined, from: string, to: string): string | null | undefined {
  try {
    const at = new URL(src!);
    return at.origin === new URL(from).origin ? new URL(at.pathname + at.search + at.hash, to).toString() : src;
  } catch {
    return src;
  }
}

/** Keeps the session's `designs`, and follows the daemon when another design opens. */
export function useHostDesigns(api: InspaApi, store: SessionStore, doc: DocStore): void {
  useEffect(() => {
    const said = sessionStorage.getItem(SAID_KEY);
    if (!said) return;
    sessionStorage.removeItem(SAID_KEY);
    toast(said);
  }, []);
  useEffect(() => {
    let live = true;
    const refresh = async () => {
      const next = await read().catch(() => null);
      if (!live || !next || leaving) return;
      let was = store.getState().designs?.open;
      // Nothing is open yet, or inspa started again: changes would go into the user's folder. The original app is
      // opened, which protects it, or the design this page is on.
      if (next.open === null && !next.unavailable) {
        const slug = IN_LIBRARY ? LIBRARY : (was ?? ORIGINAL_APP);
        const { open } = await http.postJson<{ open: string }>("/api/designs/open", { slug, ifNone: true });
        // A change that was sent before this made a design: the page follows it there, as for any first change.
        if (open !== slug) Object.assign(next, await read());
        next.open = open;
        // The library is whichever holds its changes now.
        was = IN_LIBRARY ? (was ?? open) : slug;
      }
      if (!live || leaving) return;
      if (was && next.open !== was) {
        if (was !== ORIGINAL_APP) return window.location.reload();
        const url = (await api.getConfig()).appUrl;
        const from = store.getState().app.url;
        if (from) {
          const d = doc.getState();
          d.mirror({ frames: d.frames.map((f) => ({ ...f, src: movedSrc(f.src, from, url) ?? null })) });
        }
        store.getState().mirror({ app: { ...store.getState().app, url } });
        const name = next.designs.find((x) => x.slug === next.open)?.name;
        if (name)
          toast(
            IN_LIBRARY
              ? "Your changes are in the library. The original app stays as it was."
              : `Your changes are in ${name}. The original app stays as it was.`,
          );
      }
      store.getState().mirror({ designs: next });
    };
    let last = Promise.resolve();
    const again = () => void (last = last.then(refresh).catch(() => undefined));
    again();
    window.addEventListener("focus", again);
    window.addEventListener(EVENTS_CLOSED, again);
    const off = store.subscribe((s, prev) => {
      if (s.cur !== prev.cur || s.steps.length !== prev.steps.length) again();
    });
    return () => {
      live = false;
      window.removeEventListener("focus", again);
      window.removeEventListener(EVENTS_CLOSED, again);
      off();
    };
  }, [api, store, doc]);
}

export function designCommands(api: InspaApi, store: SessionStore, link: TabLink | null = null): DesignCommands {
  const post = <T>(action: string, body: unknown) => http.postJson<T>(`/api/designs${action}`, body);
  const refresh = async () => store.getState().mirror({ designs: await read() });
  /** Opens `slug`, readies its canvas (its requests are for the tab `tab`), and goes there. */
  const go = async (slug: string, name: string, ready?: (tab?: string) => Promise<unknown>) => {
    await saved();
    if (link) {
      const tab = newTabId();
      await post("/open", { slug, tab });
      await ready?.(tab);
      return link.send({ type: "inspa:tab-go", target: { to: "design", slug, name, tab } });
    }
    leaving = true;
    try {
      await post("/open", { slug });
      await ready?.();
      // The next design's page opens with nothing picked, not with what was picked in this one.
      localStorage.removeItem("inspa:last-selection");
      window.location.reload();
    } catch (e) {
      leaving = false;
      throw e;
    }
  };
  return {
    create: async (d) => {
      const { design } = await post<{ design: Design }>("", d);
      await go(design.slug, design.name, async (tab) => {
        if (!d.pages) return;
        const there = tab
          ? createApi("", (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), [TAB_HEADER]: tab } }))
          : api;
        if (!there.getWorkspace || !there.saveWorkspace) return;
        const { workspace } = await there.getWorkspace();
        await there.saveWorkspace({ ...workspace, screens: workspace.screens.filter((s) => d.pages!.includes(s.route)) });
      });
    },
    open: (slug) => go(slug, store.getState().designs?.designs.find((d) => d.slug === slug)?.name ?? ""),
    rename: async (slug, name) => {
      await post("/rename", { slug, name });
      await refresh();
    },
    remove: async (slug, stop) => {
      const { open: was, designs } = store.getState().designs ?? {};
      // The daemon closes the page's socket while it deletes the open one: this loads the page, not that.
      leaving = slug === was;
      const { open } = await post<{ open: string | null }>("/delete", { slug, ...(stop ? { stop } : {}) }).catch((e: unknown) => {
        leaving = false;
        throw e;
      });
      if (open === was) return refresh();
      leaving = true;
      sessionStorage.setItem(SAID_KEY, `Deleted ${designs?.find((d) => d.slug === slug)?.name ?? "the design"}`);
      window.location.reload();
    },
    updates: (slug) => http.call<DesignUpdates>(`/api/designs/updates?slug=${encodeURIComponent(slug)}`),
    update: async (slug) => {
      await post("/update", { slug });
      await refresh();
    },
    start: async (slug) => (await post<{ url: string }>("/start", { slug })).url,
    copy: async (d) => {
      await post("/copy", d);
      await refresh();
    },
    planPutIn: async (slug) => {
      // An edit still on its way to the design's files goes in too.
      await saved();
      return http.call<PutInPlan>(`/api/designs/put-in?slug=${encodeURIComponent(slug)}`);
    },
    putIn: async (slug, picks) => {
      await saved();
      const done = await post<{ notInstalled?: string }>("/put-in", { slug, picks });
      await refresh();
      return done;
    },
    takeOut: async (slug) => {
      const done = await post<{ notInstalled?: string }>("/take-out", { slug });
      await refresh();
      return done;
    },
    compare: (a, b) => http.call<DesignComparison>(`/api/designs/compare?${new URLSearchParams({ a, b })}`),
  };
}
