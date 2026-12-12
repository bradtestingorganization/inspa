/**
 * Where the Cloud bundle's slots sit in the editor (master doc › E15 SY-8 UI surface; #953). Each is empty by default
 * and takes no room while empty; filling or emptying one moves nothing else:
 * - canvas layer: in the canvas world above the frames, notes and arrows, below the selection and the overlay; no box
 *   of its own (zero size, overflow visible), so it never shifts or catches the pointer unless the bundle asks;
 * - rail panel: one button after the editor's own and its panel, one panel open at a time with the editor's;
 * - avatar spot: the first thing in the people island, before the presence avatars;
 * - Share popover button and menu items: inside their popovers, which are closed while the bundle mounts.
 *
 * The bundle renders into the elements these give it (MountFn) and gets nothing from React or the stores.
 */
import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { useStore } from "zustand";
import { createSlotStore, type MountFn, type SlotFills, type SlotStore } from "./slots.js";
import { tip } from "../surfaces/tips.js";
import { cloudStatusText, type CloudStatus } from "./loader.js";
import { createStore, type StoreApi } from "zustand/vanilla";

const NO_SLOTS = createSlotStore();
const NO_STATUS = createStore<CloudStatus>(() => ({ state: "off" }));

/** `enabled`: the host passed `cloud`, so Settings › Connections has a Cloud line. */
export const CloudSlotsContext = createContext<{
  slots: SlotStore;
  status: StoreApi<CloudStatus>;
  enabled: boolean;
}>({ slots: NO_SLOTS, status: NO_STATUS, enabled: false });

export function useSlot<K extends keyof SlotFills>(key: K): SlotFills[K] {
  return useStore(useContext(CloudSlotsContext).slots, (s) => s[key]);
}

export function useCloudEnabled(): boolean {
  return useContext(CloudSlotsContext).enabled;
}

export function useCloudStatus(): CloudStatus {
  return useStore(useContext(CloudSlotsContext).status, (s) => s);
}

/** An element the bundle renders into; its disposer runs when the fill changes or the slot empties. */
export function Mount({ mount, className, testid, children }: { mount: MountFn; className?: string; testid: string; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let off: void | (() => void);
    try {
      off = mount(el);
    } catch {
      // A slot the bundle can't fill stays empty.
    }
    return () => {
      try {
        if (typeof off === "function") off();
      } catch {
        // Ignored: the slot is going anyway.
      }
      el.replaceChildren();
    };
  }, [mount]);
  return (
    <div ref={ref} className={className} data-testid={testid}>
      {children}
    </div>
  );
}

/** Canvas layer: inside the world, so the bundle draws in canvas px. */
export function CanvasLayerSlot() {
  const mount = useSlot("canvasLayer");
  return mount ? <Mount mount={mount} className="ed-slot-canvas" testid="slot-canvas-layer" /> : null;
}

/** The avatar spot in the people island. */
export function AvatarSlot() {
  const mount = useSlot("avatar");
  return mount ? <Mount mount={mount} className="ed-slot-avatar" testid="slot-avatar" /> : null;
}

/** A bundle's handler, so its own failure never reaches the editor. */
export function guarded(run: () => void): () => void {
  return () => {
    try {
      run();
    } catch {
      // The bundle's own failure.
    }
  };
}

/** The bundle's menu items, as `render` draws each one (so they match the menu they sit in). */
export function MenuSlotItems({ render }: { render: (item: { id: string; label: string; run: () => void }) => ReactNode }) {
  const items = useSlot("menuItems");
  return <>{items.map((m) => render({ id: m.id, label: m.label, run: guarded(m.run) }))}</>;
}

/**
 * The rail's Cloud button, after the editor's own. `open` is held by the rail: opening it closes the editor's panel,
 * and opening one of the editor's closes it.
 */
export function RailSlotButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const fill = useSlot("railPanel");
  if (!fill) return null;
  return (
    <button
      type="button"
      className="v-ib"
      aria-label={fill.label}
      {...tip(fill.label, undefined, "right")}
      aria-pressed={open}
      aria-expanded={open}
      data-testid="slot-rail-button"
      onClick={onToggle}
    >
      <Mount mount={fill.icon} className="ed-slot-icon" testid="slot-rail-icon" />
    </button>
  );
}

/** The Cloud panel, beside the rail where the editor's panels open. */
export function RailSlotPanel({ open }: { open: boolean }) {
  const fill = useSlot("railPanel");
  if (!fill || !open) return null;
  return (
    <section className="v-pan ed-slot-pan" aria-label={fill.label} data-testid="slot-rail-panel">
      <Mount mount={fill.panel} className="ed-slot-panbody" testid="slot-rail-panel-body" />
    </section>
  );
}

/** The one Cloud line for Settings › Connections. */
export function CloudConnection() {
  const status = useCloudStatus();
  return (
    <div className="ed-set-row" data-testid="cloud-connection" data-state={status.state}>
      <span className="ed-set-n">
        <b>inspa Cloud</b>
        <span className="ed-set-d" role="status">
          {cloudStatusText(status)}
        </span>
      </span>
      <span className={status.state === "mounted" ? "ed-set-tag ed-set-tag--on" : "ed-set-tag"}>{status.state === "mounted" ? "Connected" : "Off"}</span>
    </div>
  );
}

/** "Update inspa to use Cloud", shown only when Cloud sent a bundle for a newer slot API. */
export function CloudUpdateNotice() {
  const status = useCloudStatus();
  if (status.state !== "update") return null;
  return (
    <div className="ed-cloud-update" role="status" data-testid="cloud-update">
      {cloudStatusText(status)}
    </div>
  );
}
