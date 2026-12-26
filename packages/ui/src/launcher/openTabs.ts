/**
 * The tabs of Inspa's window: Home first, then what is open, each a design of a project on this computer. Pure; the
 * strip and the frames are Tabs.tsx.
 */
import { useCallback, useEffect, useLayoutEffect, useReducer } from "react";
import { newTabId, type TabAbout } from "../shell/tabLink.js";
import type { LauncherApi } from "./api.js";
import { ORIGINAL } from "./projects.js";

export interface Tab {
  id: string;
  /** The project's folder. */
  root: string;
  /** The address of its editor, with what it was opened at. */
  url: string;
  /** Grows each time its frame is sent to `url` again. */
  loads: number;
  project: string;
  slug: string | null;
  name: string | null;
  working: boolean;
  /** An agent finished in it while another tab was in front. */
  news: boolean;
}

/** Home is the tab without an id. */
export interface Tabs {
  tabs: readonly Tab[];
  active: string | null;
}

export type TabsAction =
  | { do: "open"; tab: Pick<Tab, "id" | "root" | "url" | "project" | "slug" | "name"> }
  | { do: "go"; id: string; url: string }
  | { do: "show"; id: string | null }
  | { do: "step"; by: 1 | -1 }
  | { do: "about"; id: string; about: TabAbout }
  | { do: "close"; ids: readonly string[] };

export const NO_TABS: Tabs = { tabs: [], active: null };

export function tabsReducer(s: Tabs, a: TabsAction): Tabs {
  const change = (id: string, to: Partial<Tab>) => s.tabs.map((t) => (t.id === id ? { ...t, ...to } : t));
  switch (a.do) {
    case "open":
      return { tabs: [...s.tabs, { loads: 0, working: false, news: false, ...a.tab }], active: a.tab.id };
    case "go":
      return { tabs: s.tabs.map((t) => (t.id === a.id ? { ...t, url: a.url, loads: t.loads + 1, news: false } : t)), active: a.id };
    case "show":
      return a.id === null || s.tabs.some((t) => t.id === a.id) ? { tabs: a.id ? change(a.id, { news: false }) : s.tabs, active: a.id } : s;
    case "step": {
      const all = [null, ...s.tabs.map((t) => t.id)];
      return tabsReducer(s, { do: "show", id: all[(all.indexOf(s.active) + a.by + all.length) % all.length]! });
    }
    case "about": {
      const was = s.tabs.find((t) => t.id === a.id);
      if (!was) return s;
      const { project, slug, name, working } = a.about;
      const done = was.working && !working && s.active !== a.id;
      return { ...s, tabs: change(a.id, { project: project ?? was.project, slug: slug ?? was.slug, name: name ?? was.name, working, news: was.news || done }) };
    }
    case "close": {
      const at = s.tabs.findIndex((t) => t.id === s.active);
      const left = s.tabs.filter((t) => !a.ids.includes(t.id));
      if (left.length === s.tabs.length) return s;
      if (s.active === null || !a.ids.includes(s.active)) return { ...s, tabs: left };
      // The one that takes its place, else the one before it, else Home.
      const next = s.tabs.slice(at + 1).find((t) => left.includes(t)) ?? left.filter((t) => s.tabs.indexOf(t) < at).at(-1);
      return { tabs: left, active: next?.id ?? null };
    }
  }
}

/** The tab that shows this design of the project already. */
export const tabOn = (s: Tabs, root: string, slug: string | undefined): Tab | undefined =>
  s.tabs.find((t) => t.root === root && t.id === s.active && (slug === undefined || t.slug === slug)) ??
  s.tabs.find((t) => t.root === root && (slug === undefined || t.slug === slug));

/** An editor's address for the tab `id`. */
export function tabUrl(editorUrl: string, id: string): string {
  const url = new URL(editorUrl);
  url.searchParams.set("tab", id);
  return url.toString();
}

/** What the tab is called: its design, which says more than a project's name does twice. */
export const tabTitle = (t: Pick<Tab, "name" | "project" | "slug">): string => (t.name && t.slug !== ORIGINAL ? t.name : t.project);

const KEPT = "inspa.tabs";

function kept(): Tabs {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEPT) ?? "null") as Tabs | null;
    if (!s || !Array.isArray(s.tabs)) return NO_TABS;
    // A reload stays where it was. Coming back to Home's address is asking for Home.
    const reloaded = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
    return { tabs: s.tabs.map((t) => ({ ...t, working: false, loads: 0 })), active: reloaded ? s.active : null };
  } catch {
    return NO_TABS;
  }
}

export function useTabs(api: LauncherApi) {
  const [state, dispatch] = useReducer(tabsReducer, NO_TABS, kept);
  const roots = JSON.stringify([...new Set(state.tabs.map((t) => t.root))]);
  // The server keeps a project running while it has a tab.
  useEffect(() => {
    // Not told: they stop when another project opens, as without tabs.
    void api.post("/api/launcher/home/tabs", { paths: JSON.parse(roots) as string[] }).catch(() => undefined);
  }, [api, roots]);
  // A reload of the window shows them again, also one right after a tab was picked.
  useLayoutEffect(() => {
    try {
      sessionStorage.setItem(KEPT, JSON.stringify(state));
    } catch {
      // they just aren't kept
    }
  }, [state]);
  const closeOf = useCallback(
    (root: string, slug?: string) => dispatch({ do: "close", ids: state.tabs.filter((t) => t.root === root && (!slug || t.slug === slug)).map((t) => t.id) }),
    [state.tabs],
  );
  return { state, dispatch, closeOf, newId: newTabId };
}
