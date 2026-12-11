/**
 * Per-frame run state bridged from `RunsCanvas` to `Canvas` (`FrameHeader`, `FrameView`, `FrameBody`) via a single
 * zustand store so each frame selector only re-renders the exact frame whose aura, skeleton, hold, or ripple changed.
 */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { AgentTag } from "./editing.js";

export type AuraLifecycle = "open" | "closing" | "closed";

export interface FrameAuraState {
  state: AuraLifecycle;
  phase: "working" | "waiting";
  agent: string;
  periodMs: number;
  dim: boolean;
  tags: readonly AgentTag[];
}

export interface FrameBox {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
  delayMs?: number;
  /** The whole frame (a screen run, an open run's planned screen): x, y, width and height are not used. */
  fill?: boolean;
}

interface FramesRunState {
  ids: ReadonlySet<string>;
  auras: Readonly<Record<string, FrameAuraState>>;
  skeletons: Readonly<Record<string, readonly FrameBox[]>>;
  holding: ReadonlySet<string>;
  ripples: Readonly<Record<string, readonly FrameBox[]>>;
  openRun: ((id: string) => void) | null;
}

const EMPTY_BOXES: readonly FrameBox[] = [];

const store = createStore<FramesRunState>(() => ({
  ids: new Set(),
  auras: {},
  skeletons: {},
  holding: new Set(),
  ripples: {},
  openRun: null,
}));

export function setEditingFrames(ids: ReadonlySet<string>): void {
  const cur = store.getState().ids;
  if (cur.size === ids.size && [...ids].every((i) => cur.has(i))) return;
  store.setState({ ids });
}

export function setFrameAuras(auras: Readonly<Record<string, FrameAuraState>>): void {
  store.setState({ auras });
}

export function setFrameSkeletons(skeletons: Readonly<Record<string, readonly FrameBox[]>>): void {
  store.setState({ skeletons });
}

export function setHoldingFrames(holding: ReadonlySet<string>): void {
  const cur = store.getState().holding;
  if (cur.size === holding.size && [...holding].every((i) => cur.has(i))) return;
  store.setState({ holding });
}

export function setFrameRipples(ripples: Readonly<Record<string, readonly FrameBox[]>>): void {
  store.setState({ ripples });
}

export function setOpenRunHandler(fn: ((id: string) => void) | null): void {
  store.setState({ openRun: fn });
}

export function resetFramesRunState(): void {
  store.setState({ ids: new Set(), auras: {}, skeletons: {}, holding: new Set(), ripples: {}, openRun: null });
}

export function openFrameRun(id: string): void {
  store.getState().openRun?.(id);
}

export function useFrameEditing(frameId: string): boolean {
  return useStore(store, (s) => s.ids.has(frameId));
}

export function useFrameAura(frameId: string): FrameAuraState | null {
  return useStore(store, (s) => s.auras[frameId] ?? null);
}

export function useFrameSkeletons(frameId: string): readonly FrameBox[] {
  return useStore(store, (s) => s.skeletons[frameId] ?? EMPTY_BOXES);
}

export function useFrameHolding(frameId: string): boolean {
  return useStore(store, (s) => s.holding.has(frameId));
}

export function useFrameRipples(frameId: string): readonly FrameBox[] {
  return useStore(store, (s) => s.ripples[frameId] ?? EMPTY_BOXES);
}
