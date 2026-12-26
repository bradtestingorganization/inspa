/**
 * What Inspa's window and the canvases in its tabs say to each other. The window is Home's page (launcher/Tabs.tsx);
 * each tab is a frame with a project's own editor in it, from another port, so they talk by `postMessage`.
 *
 * The editor's page has its tab's id in its address (`?tab=`). It sends that with every request ({@link sendTab}), and
 * the project's server keeps a design open for each tab. An editor that is not in a tab (opened alone in a browser)
 * has no {@link tabLink}, and goes to other designs and to Home in its own page.
 */
import { TAB_HEADER } from "@inspa/protocol";
import type { Appearance } from "../kit/appearance.js";

/** What a tab shows, in the words its label has. */
export interface TabAbout {
  project: string | null;
  /** The design's slug, or `original`; null until the project's server has said. */
  slug: string | null;
  name: string | null;
  /** An agent is at work in it. */
  working: boolean;
}

/** Where a tab asks the window to go. */
export type TabTarget =
  | { to: "home" }
  /** Another project, by its folder; without one, the person picks it. */
  | { to: "project"; folder?: string }
  /** A design of this project. `tab`: the id its server has it open under already. */
  | { to: "design"; slug: string; name: string; tab: string }
  /** This project's library, on the component with this id when there is one. */
  | { to: "library"; component?: string };

export type FromTab =
  | { type: "inspa:tab-about"; about: TabAbout }
  | { type: "inspa:tab-go"; target: TabTarget }
  | { type: "inspa:tab-key"; key: TabKey }
  /** Everything is written, so the tab may go. */
  | { type: "inspa:tab-ready-to-close" }
  /** The theme was changed in it. */
  | { type: "inspa:tab-theme"; theme: Appearance }
  | { type: "inspa:tab-notify"; title: string; body: string; tag: string }
  /** A folder is wanted from the computer's own dialog, which only the window reaches. */
  | { type: "inspa:tab-pick-folder"; title: string };

export type ToTab =
  | { type: "inspa:window-close" }
  /** The theme was changed in another tab. */
  | { type: "inspa:window-theme"; theme: Appearance }
  /** A new version of the desktop app is ready. */
  | { type: "inspa:window-update"; ready: boolean }
  /** The library is wanted on this component. */
  | { type: "inspa:window-library"; component: string }
  /** A notification this tab asked for was clicked. */
  | { type: "inspa:window-notified"; tag: string }
  /** The folder that was picked, null when it was cancelled; without one, the dialog didn't open. */
  | { type: "inspa:window-folder"; folder?: string | null };

export type TabKey = "next" | "previous" | "close";

/** ⌃Tab and ⌃⇧Tab go through the tabs, ⌘W closes one (a browser keeps that for its own). */
export function tabKeyOf(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): TabKey | null {
  if (e.altKey) return null;
  if (e.key === "Tab" && e.ctrlKey && !e.metaKey) return e.shiftKey ? "previous" : "next";
  if (e.key.toLowerCase() === "w" && (e.ctrlKey || e.metaKey) && !e.shiftKey) return "close";
  return null;
}

/** A tab's id: also what its project's server knows it by. */
export const newTabId = (): string => crypto.randomUUID();

/** This page's tab, or null. */
export const THIS_TAB: string | null = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("tab");

/** This page has its project's library open (`?file=library`), not a design. */
export const IN_LIBRARY: boolean = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("file") === "library";

/** An editor's address with its project's library open, on `component` when there is one. */
export function libraryUrl(editorUrl: string, component?: string): string {
  const url = new URL("/", editorUrl);
  url.searchParams.set("file", "library");
  if (component) url.searchParams.set("component", component);
  return url.toString();
}

/** An address of this computer. */
export const isLocal = (origin: string): boolean => {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
};

/** Every request to this page's own server says which tab it is for. */
export function sendTab(tab: string | null = THIS_TAB, win: Window = window): void {
  if (!tab) return;
  const plain = win.fetch.bind(win);
  win.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, win.location.href);
    if (url.origin !== win.location.origin) return plain(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has(TAB_HEADER)) headers.set(TAB_HEADER, tab);
    return plain(input, { ...init, headers });
  };
}

/** The name a tab's frame has in the desktop app: a frame can't see that by itself on a Mac. */
export const DESKTOP_TAB = "inspa-desktop";

export interface TabLink {
  /** The window is the desktop app's, not a browser's. */
  desktop: boolean;
  send(message: FromTab): void;
  on(hear: (message: ToTab) => void): () => void;
}

/** The window this page is a tab of; null when it stands alone. */
export function tabLink(win: Window = window, tab: string | null = THIS_TAB): TabLink | null {
  if (!tab || win.parent === win) return null;
  // Only a page of this computer is told anything. A web page can put any address in a frame.
  const above = win.location.ancestorOrigins?.[0] ?? (win.document.referrer ? new URL(win.document.referrer).origin : "");
  if (!isLocal(above)) return null;
  return {
    desktop: win.name === DESKTOP_TAB,
    send: (message) => win.parent.postMessage(message, above),
    on(hear) {
      const listen = (e: MessageEvent) => {
        const type = (e.data as { type?: unknown } | null)?.type;
        if (e.source === win.parent && e.origin === above && typeof type === "string" && type.startsWith("inspa:window-")) hear(e.data as ToTab);
      };
      win.addEventListener("message", listen);
      return () => win.removeEventListener("message", listen);
    },
  };
}
