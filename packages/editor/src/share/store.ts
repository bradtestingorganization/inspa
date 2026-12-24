/**
 * What Share knows: who is signed in, the project's links, and the one that is being made. It outlives the menu: closing
 * that stops nothing, and a link that is ready while it is closed says so in a toast.
 */
import type { SharedLinkDetail, SharePage, ShareState } from "@inspa/protocol";
import { createStore } from "zustand/vanilla";
import { appPages } from "../drafts/PrototypeCard.js";
import type { Frame } from "../doc.js";
import type { ShareCommands } from "../stores.js";
import { toast } from "../surfaces/toasts.js";

export type ShareView = { is: "links" } | { is: "new" } | { is: "link"; id: string };

interface ShareData {
  /** Null until the daemon has answered. */
  state: ShareState | null;
  view: ShareView;
  /** The open link, once it is read. */
  link: SharedLinkDetail | null;
  /** What is being made ("Making your link"). */
  busy: string | null;
  error: string | null;
  /** Pages the last link couldn't hold. */
  leftOut: string[];
}

const START: ShareData = { state: null, view: { is: "links" }, link: null, busy: null, error: null, leftOut: [] };
export const shareStore = createStore<ShareData>(() => START);
const set = shareStore.setState;

export const whyNot = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn't work. Try again.");

/** A failed look changes nothing: the next one tries again. */
export async function loadShare(cmd: ShareCommands): Promise<void> {
  const state = await cmd.state().catch(() => null);
  if (state) set({ state });
}

export const show = (view: ShareView) => set({ view, link: null, error: null, leftOut: [] });

/** Takes the link as it is now, in the list too. */
export function keep(link: SharedLinkDetail): void {
  const { state, view } = shareStore.getState();
  const { thread: _thread, versions: _versions, verdicts: _verdicts, ...row } = link;
  if (state)
    set({ state: { ...state, links: state.links.some((l) => l.id === row.id) ? state.links.map((l) => (l.id === row.id ? row : l)) : [row, ...state.links] } });
  if (view.is === "link" && view.id === link.id) set({ link });
}

/** The pages a link can hold: the app's own, at the size they have on the canvas. */
export const sharePages = (frames: readonly Frame[]): (SharePage & { id: string })[] =>
  appPages(frames).flatMap((f) => {
    if (!f.src || f.draft) return [];
    const { pathname, search } = new URL(f.src, "http://app");
    return [{ id: f.id, name: f.name, route: `${pathname}${search}`, width: f.w, height: f.h }];
  });

/** The page on the canvas a comment is about. */
export function pageOf(frames: readonly Frame[], route: string): Frame | undefined {
  const plain = (r: string) =>
    r
      .replace(/[?#].*$/, "")
      .replace(/index\.html?$/, "")
      .replace(/\/+$/, "") || "/";
  return appPages(frames).find((f) => f.src && !f.draft && plain(new URL(f.src, "http://app").pathname) === plain(route));
}

/** Makes a link, or the next version of one. `watched`: whether the menu is open, asked when it ends. */
export async function makeLink(cmd: ShareCommands, opts: Parameters<ShareCommands["create"]>[0], watched: () => boolean): Promise<void> {
  if (shareStore.getState().busy) return;
  set({ busy: opts.link ? "Updating the link" : "Making your link", error: null, leftOut: [] });
  try {
    const { link, leftOut } = await cmd.create(opts);
    set({ busy: null, view: { is: "link", id: link.id }, leftOut });
    keep(link);
    if (!watched()) toast(opts.link ? "Updated the link" : "Your link is ready", { action: { label: "Copy link", run: () => void copyLink(link.url) } });
  } catch (e) {
    set({ busy: null, error: whyNot(e) });
    if (!watched()) toast(opts.link ? "The link wasn't updated" : "The link wasn't made");
  }
}

export const copyLink = (url: string) =>
  navigator.clipboard.writeText(url).then(
    () => toast("Copied the link"),
    () => toast("Couldn't copy the link"),
  );
