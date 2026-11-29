/**
 * The composer's own store (master doc › E10 Composer, CM-1, CM-3, CM-3e, CM-7): per window, never synced. It holds
 * the draft text (kept on blur), whether the input is open, the go-to mode, the permission mode, ×3, whether the
 * target chip was removed, the highlighted suggestion and the last prompt sent (↑ in an empty input recalls it).
 */
import { createStore, type StoreApi } from "zustand/vanilla";

/** CM-3e: the run's leash. Visual only is the default (P0-3). */
export type PermissionMode = "ask" | "visual" | "auto";

export const PERMISSION_MODES: readonly PermissionMode[] = Object.freeze(["ask", "visual", "auto"] as const);

export const PERMISSION_LABEL: Readonly<Record<PermissionMode, string>> = Object.freeze({
  ask: "Ask before edits",
  visual: "Visual only",
  auto: "Auto",
});

export interface ComposerData {
  text: string;
  open: boolean;
  /** ⌘P: a "Go to" chip, and only places are offered. */
  goTo: boolean;
  mode: PermissionMode;
  /** CM-7: off by default (Decisions 29 Nov, Defaults). */
  x3: boolean;
  /** CM-4: ⌫ at the start of the input took the target chip off; the prompt goes to the whole screen. */
  targetCleared: boolean;
  /** The highlighted suggestion row, or -1 for the default one (the prompt; in go-to mode the first place). */
  active: number;
  lastPrompt: string;
  /** The draft put aside while Go to mode has the input; it comes back when Go to ends. */
  stash: string;
}

export interface ComposerState extends ComposerData {
  setText: (text: string) => void;
  setOpen: (open: boolean) => void;
  setGoTo: (on: boolean) => void;
  /** ⇧Tab: Ask → Visual only → Auto → Ask. */
  cycleMode: () => void;
  setMode: (mode: PermissionMode) => void;
  toggleX3: () => void;
  setTargetCleared: (on: boolean) => void;
  setActive: (i: number) => void;
  /** Sending clears the input and remembers the prompt. */
  sent: (prompt: string) => void;
  /** After a run: Auto applies to that prompt only, so Visual only comes back. */
  afterRun: () => void;
  /** After a pick: the text goes, or in Go to mode the query goes and the draft comes back. */
  clear: () => void;
}

export type ComposerStore = StoreApi<ComposerState>;

export function nextMode(mode: PermissionMode): PermissionMode {
  const i = PERMISSION_MODES.indexOf(mode);
  return PERMISSION_MODES[(i + 1) % PERMISSION_MODES.length]!;
}

export function createComposerStore(init: Partial<ComposerData> = {}): ComposerStore {
  return createStore<ComposerState>((set) => ({
    text: "",
    open: false,
    goTo: false,
    mode: "visual",
    x3: false,
    targetCleared: false,
    active: -1,
    lastPrompt: "",
    stash: "",
    ...init,
    setText: (text) => set((s) => (s.text === text ? s : { text, active: -1 })),
    setOpen: (open) => set((s) => (s.open === open ? s : { open })),
    setGoTo: (goTo) =>
      set((s) => (s.goTo === goTo ? s : goTo ? { goTo, active: -1, stash: s.text, text: "" } : { goTo, active: -1, text: s.stash, stash: "" })),
    cycleMode: () => set((s) => ({ mode: nextMode(s.mode) })),
    setMode: (mode) => set({ mode }),
    toggleX3: () => set((s) => ({ x3: !s.x3 })),
    setTargetCleared: (targetCleared) => set({ targetCleared }),
    setActive: (active) => set({ active }),
    sent: (prompt) => set({ text: "", lastPrompt: prompt, goTo: false, stash: "", active: -1, targetCleared: false }),
    afterRun: () => set((s) => (s.mode === "auto" ? { mode: "visual" } : s)),
    clear: () => set((s) => (s.goTo ? { goTo: false, text: s.stash, stash: "", active: -1 } : { text: "", active: -1 })),
  }));
}
