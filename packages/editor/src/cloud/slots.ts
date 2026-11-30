/**
 * The UI surface of the extension points (master doc › E15 SY-8, "UI surface" row, 30 Nov; Decisions › Cloud code):
 * named slots the signed Cloud bundle fills. Cloud features (SH-14, PN-9, PP-1 to PP-10) are built in the private
 * Cloud repo; this repo only has the slots and the loader (loader.ts). Every slot is empty by default.
 *
 * The bundle gets one frozen `SlotApi` and nothing else: no stores, no commands, no React. DOM slots hand it an
 * element to render into however it likes and take back a disposer; the menu and the Share button take plain data.
 *
 * Versioned: `SLOT_API_VERSION` goes up whenever a slot is added or changes shape. A bundle built for a newer version
 * than this app has is not mounted (the editor says "Update inspa to use Cloud").
 *
 * The master doc puts these types in @inspa/protocol; that package is the engine lane's, so they live here for now
 * (#953 says so). They depend on nothing in the editor, so moving them is a plain move.
 */
import { createStore, type StoreApi } from "zustand/vanilla";

export const SLOT_API_VERSION = 1;

/** Mounts into the element the editor gives it; returns what undoes that. */
export type MountFn = (el: HTMLElement) => void | (() => void);

/** A rail button with its panel (PN-*): one button after the editor's own, opening a panel the bundle renders. */
export interface RailPanelFill {
  id: string;
  /** The button's name, for its tooltip and aria-label. */
  label: string;
  /** Renders the button's glyph (16 px). */
  icon: MountFn;
  /** Renders the panel's body. */
  panel: MountFn;
}

/** One item in a menu: the mark's menu. */
export interface MenuItemFill {
  id: string;
  label: string;
  run: () => void;
}

/** The button at the foot of the Share popover (Private link, comments on a link). */
export interface ShareButtonFill {
  id: string;
  label: string;
  run: () => void;
}

/** What each slot holds. */
export interface SlotFills {
  /** Over the frames and under the selection: teammate cursors and selections, comment pins. */
  canvasLayer: MountFn | null;
  railPanel: RailPanelFill | null;
  /** The avatar spot in the top bar (SH-14 presence avatars). */
  avatar: MountFn | null;
  shareButton: ShareButtonFill | null;
  menuItems: readonly MenuItemFill[];
}

export type SlotName = keyof SlotFills;

export const EMPTY_SLOTS: SlotFills = {
  canvasLayer: null,
  railPanel: null,
  avatar: null,
  shareButton: null,
  menuItems: [],
};

export type SlotStore = StoreApi<SlotFills>;

export function createSlotStore(): SlotStore {
  return createStore<SlotFills>(() => ({ ...EMPTY_SLOTS }));
}

/**
 * Everything a bundle can reach. Each fill replaces what that slot held and returns a disposer that empties it again
 * (only if it still holds that fill).
 */
export interface SlotApi {
  readonly version: number;
  fillCanvasLayer(mount: MountFn): () => void;
  fillRailPanel(fill: RailPanelFill): () => void;
  fillAvatar(mount: MountFn): () => void;
  fillShareButton(fill: ShareButtonFill): () => void;
  addMenuItem(item: MenuItemFill): () => void;
}

/** The API a bundle is mounted with, over one slot store. Frozen: a bundle can't add to it or reach past it. */
export function slotApi(store: SlotStore): SlotApi {
  const one =
    <K extends "canvasLayer" | "railPanel" | "avatar" | "shareButton">(key: K) =>
    (fill: NonNullable<SlotFills[K]>) => {
      store.setState({ [key]: fill } as Partial<SlotFills>);
      return () => {
        if (store.getState()[key] === fill) store.setState({ [key]: null } as Partial<SlotFills>);
      };
    };
  return Object.freeze({
    version: SLOT_API_VERSION,
    fillCanvasLayer: one("canvasLayer"),
    fillRailPanel: one("railPanel"),
    fillAvatar: one("avatar"),
    fillShareButton: one("shareButton"),
    addMenuItem(item: MenuItemFill) {
      store.setState((s) => ({
        menuItems: [...s.menuItems.filter((m) => m.id !== item.id), item],
      }));
      return () =>
        store.setState((s) => ({
          menuItems: s.menuItems.filter((m) => m !== item),
        }));
    },
  });
}

/** Empties every slot. */
export function clearSlots(store: SlotStore): void {
  store.setState({ ...EMPTY_SLOTS });
}
