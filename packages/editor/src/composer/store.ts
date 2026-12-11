/**
 * The composer's own store (master doc › E10 Composer, CM-1, CM-3, CM-3e, CM-7): per window, never synced. It holds
 * the draft text (kept on blur), whether the input is open, the go-to mode, the permission mode, ×3, whether the
 * target chip was removed, the highlighted suggestion and the last prompt sent (↑ in an empty input recalls it).
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Mention } from "./mentions.js";
import type { ComposerPrompt } from "./Composer.js";

/**
 * CM-1 / CM-10: a prompt sent while offline, queued locally, one per target. Everything is frozen when it was sent
 * (text, target, mode, ×3, agent, mentions), so a selection or mode changed before the connection comes back doesn't
 * change it. Kept in memory for this window only: a reload drops the queue.
 */
export type QueuedPrompt = ComposerPrompt;

/** Which composer menu is open above it (CM-3a +, CM-3c @, CM-8 agent); one at a time. */
export type ComposerMenu = "plus" | "mention" | "agent" | "mode" | null;

/** CM-3e: the run's leash. Visual only is the default (P0-3). */
export type PermissionMode = "ask" | "visual" | "auto";

export const PERMISSION_MODES: readonly PermissionMode[] = Object.freeze(["ask", "visual", "auto"] as const);

export const PERMISSION_LABEL: Readonly<Record<PermissionMode, string>> = Object.freeze({
  // V3-08 state E, CM-8 (#1310): the board's words.
  ask: "Ask first",
  visual: "Visual only",
  auto: "Anything",
});

/** CM-6: a reference image attached to the prompt: uploading, attached, or failed with why. */
export interface Attachment {
  id: string;
  name: string;
  status: "uploading" | "attached" | "failed";
  /** The thumbnail (a data URL) and the request payload, once read. */
  src?: string;
  mediaType?: string;
  data?: string;
  error?: string;
}

export const MAX_ATTACHMENTS = 4;
export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
export const ATTACHMENT_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** Why `file` can't be attached (words for the designer), or null. */
export function attachmentProblem(file: { name?: string; type: string; size: number }, attached: number): string | null {
  if (attached >= MAX_ATTACHMENTS) return `You can attach up to ${MAX_ATTACHMENTS} images to one prompt.`;
  if (!ATTACHMENT_TYPES.includes(file.type)) return "Only PNG, JPEG or WebP images can be attached.";
  if (file.size > MAX_ATTACHMENT_BYTES) return `That image is ${(file.size / 1048576).toFixed(1)} MB; the most is ${MAX_ATTACHMENT_BYTES / 1048576} MB.`;
  return null;
}

export interface ComposerData {
  /** CM-6: images attached to the next prompt. */
  attachments: Attachment[];
  /** CM-3b: the skill picked at the start of the input, a chip; the rest of the line is its input. */
  skill: string | null;
  /** Plan first (#736): the agent proposes a plan and asks before it edits; off by default. */
  plan: boolean;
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
  /** CM-5: picked mentions, grey chips that travel with the prompt. */
  mentions: Mention[];
  /** CM-8: the picker's agent ("claude", "codex", "cursor" or "all"); an @agent chip overrides it for one prompt. */
  agent: string;
  menu: ComposerMenu;
  /** CM-1: the drag over the composer carries files ("Drop to attach"). */
  dropping: boolean;
  /** CM-10: prompts sent while offline, in the order they were sent. */
  queued: QueuedPrompt[];
  /** V3-08: the composer's shape (`nextShape`); `open` is true exactly while it is "open". */
  shape: ComposerShape;
  /** The host is offline: a send keeps the card open (V3-08 MO-CM-19). */
  offline: boolean;
}

export interface ComposerState extends ComposerData {
  setText: (text: string) => void;
  setOpen: (open: boolean) => void;
  setGoTo: (on: boolean) => void;
  /** ⇧Tab: Ask → Visual only → Auto → Ask. */
  cycleMode: () => void;
  setMode: (mode: PermissionMode) => void;
  toggleX3: () => void;
  togglePlan: () => void;
  setSkill: (name: string | null) => void;
  setTargetCleared: (on: boolean) => void;
  setActive: (i: number) => void;
  /** Sending clears the input and remembers the prompt. */
  sent: (prompt: string) => void;
  /** After a run: Auto applies to that prompt only, so Visual only comes back. */
  afterRun: () => void;
  /** After a pick: the text goes, or in Go to mode the query goes and the draft comes back. */
  clear: () => void;
  addAttachment: (a: Attachment) => void;
  patchAttachment: (id: string, p: Partial<Attachment>) => void;
  removeAttachment: (id: string) => void;
  addMention: (m: Mention) => void;
  removeMention: (m: Mention) => void;
  setAgent: (agent: string) => void;
  setMenu: (menu: ComposerMenu) => void;
  setDropping: (on: boolean) => void;
  /** CM-10 offline: adds prompts to the end of the local queue. */
  enqueue: (ps: readonly QueuedPrompt[]) => void;
  /** Empties the queue and returns what it held, so a flush can only ever send each prompt once. */
  takeQueued: () => QueuedPrompt[];
  /** V3-08: moves the shape on (`nextShape`), keeping `open` in step. */
  shapeEvent: (event: ShapeEvent) => void;
}

export type ComposerStore = StoreApi<ComposerState>;

/**
 * The composer's shape (master doc › V3-08 Composer, DOM contract; T-CM-01): the capsule at rest, the card while you
 * write, sending while the drop is in the air, and the decide strip while a ×3 result waits for a pick. It is its own
 * state, not the input's focus: after a send the composer is back at rest with focus still in the input, ready for the
 * next prompt.
 */
export type ComposerShape = "rest" | "open" | "sending" | "deciding";
export type ShapeEvent = "focus" | "type" | "send" | "landed" | "esc" | "blur" | "options" | "pick" | "keep";

export function nextShape(shape: ComposerShape, event: ShapeEvent, opts: { offline?: boolean } = {}): ComposerShape {
  if (shape === "deciding") return event === "pick" || event === "keep" ? "rest" : "deciding";
  switch (event) {
    case "options":
      return "deciding";
    case "focus":
      return shape === "rest" ? "open" : shape;
    case "type":
      return shape === "rest" || shape === "sending" ? "open" : shape;
    case "send":
      // Offline blocks sending (the card says why); otherwise the drop leaves and the card sinks.
      return shape === "open" && !opts.offline ? "sending" : shape;
    case "landed":
      return shape === "sending" ? "rest" : shape;
    case "esc":
    case "blur":
      return shape === "open" ? "rest" : shape;
    default:
      return shape;
  }
}

/** CM-3c: an @agent chip runs this prompt with that agent (the last one wins); otherwise the picker's agent. */
export function promptAgent(s: Pick<ComposerData, "agent" | "mentions">): string {
  for (let i = s.mentions.length - 1; i >= 0; i--) if (s.mentions[i]!.kind === "agent") return s.mentions[i]!.id;
  return s.agent;
}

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
    mentions: [],
    attachments: [],
    plan: false,
    skill: null,
    agent: "claude",
    menu: null,
    dropping: false,
    queued: [],
    shape: "rest",
    offline: false,
    ...init,
    setText: (text) => set((s) => (s.text === text ? s : { text, active: -1 })),
    // The old open flag drives the shape too: opening is a focus, closing a blur (a send has its own event).
    setOpen: (open) =>
      set((s) => {
        if (s.open === open) return s;
        const shape = open ? nextShape(s.shape === "sending" ? "rest" : s.shape, "focus") : nextShape(s.shape, "blur");
        return { open, shape };
      }),
    shapeEvent: (event) =>
      set((s) => {
        const shape = nextShape(s.shape, event, { offline: s.offline });
        return shape === s.shape ? s : { shape, open: shape === "open" };
      }),
    setGoTo: (goTo) =>
      set((s) => (s.goTo === goTo ? s : goTo ? { goTo, active: -1, stash: s.text, text: "" } : { goTo, active: -1, text: s.stash, stash: "" })),
    cycleMode: () => set((s) => ({ mode: nextMode(s.mode) })),
    setMode: (mode) => set({ mode }),
    toggleX3: () => set((s) => ({ x3: !s.x3 })),
    setSkill: (skill) => set((s) => (s.skill === skill ? s : { skill, text: "", active: -1 })),
    togglePlan: () => set((s) => ({ plan: !s.plan })),
    setTargetCleared: (targetCleared) => set({ targetCleared }),
    setActive: (active) => set({ active }),
    sent: (prompt) =>
      set({
        text: "",
        lastPrompt: prompt,
        goTo: false,
        stash: "",
        active: -1,
        targetCleared: false,
        mentions: [],
        attachments: [],
        skill: null,
        menu: null,
        // V3-08 CM-10: ×3 resets after each send; one result stays the default.
        x3: false,
      }),
    afterRun: () => set((s) => (s.mode === "auto" ? { mode: "visual" } : s)),
    clear: () => set((s) => (s.goTo ? { goTo: false, text: s.stash, stash: "", active: -1 } : { text: "", active: -1 })),
    addAttachment: (a) => set((s) => ({ attachments: [...s.attachments, a] })),
    patchAttachment: (id, p) =>
      set((s) => ({
        attachments: s.attachments.map((a) => (a.id === id ? { ...a, ...p } : a)),
      })),
    removeAttachment: (id) => set((s) => ({ attachments: s.attachments.filter((a) => a.id !== id) })),
    addMention: (m) => set((s) => (s.mentions.some((x) => x.kind === m.kind && x.id === m.id) ? s : { mentions: [...s.mentions, m] })),
    removeMention: (m) =>
      set((s) => ({
        mentions: s.mentions.filter((x) => !(x.kind === m.kind && x.id === m.id)),
      })),
    setAgent: (agent) => set({ agent }),
    setMenu: (menu) => set((s) => (s.menu === menu ? s : { menu, active: -1 })),
    setDropping: (dropping) => set((s) => (s.dropping === dropping ? s : { dropping })),
    enqueue: (ps) => set((s) => (ps.length ? { queued: [...s.queued, ...ps] } : s)),
    takeQueued: () => {
      let out: QueuedPrompt[] = [];
      set((s) => {
        out = s.queued;
        return out.length ? { queued: [] } : s;
      });
      return out;
    },
  }));
}
