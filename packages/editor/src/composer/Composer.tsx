/**
 * The composer (master doc › E10 Composer; #609, part 1): one input at the bottom of the canvas for commands (/),
 * going to a screen (⌘P) and prompting the agent (⌘K). Built so far: the frame (CM-1), the input with its control
 * row (CM-3), / commands (CM-3b, built-ins plus `registerCommand`), the permission mode (CM-3e), the target chip for
 * the selected elements or frames (CM-4), the tools (CM-2, Select and Interact), ×3 (CM-7), the agent's name (CM-8, plain ink), Send (CM-10), the suggestions (CM-11)
 * and the no-agent state. The +, @ and voice menus, attachments, the agent picker and the element chip are part 2.
 *
 * It holds no project state: it reads the doc and view stores and sends through the host's `prompt` command, one
 * prompt per target. Without `prompt` (no agent connected), commands and Go to still work and the prompt row says how
 * to connect, in place. Classes are the kit's (@inspa/kit/composer.css); composer.css only places it.
 */
import { onCompose } from "./compose.js";
import {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useStore } from "zustand";
import "@inspa/kit/composer.css";
import { liquid } from "@inspa/kit/motion";
import { ContextChips, useContextPicker } from "../context/ContextChips.js";
import "./composer.css";
import type { Frame } from "../doc.js";
import { createPanelCamera } from "../panels/flights.js";
import { flyTarget } from "../panels/geometry.js";
import {
  driftOf,
  OverlayContext,
  type ElementRef,
} from "../overlay/selection.js";
import { runView, type RunView } from "../runs/checkView.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import { viewingPlaceholder } from "../history/readOnly.js";
import { drawnContext } from "../scene/draw.js";
import { ThumbsContext, useThumb } from "../inspector/thumbs.js";
import { NO_SNAPSHOTS, type SnapshotSource } from "../snapshots.js";
import type { EditorCommands } from "../stores.js";
import {
  commandList,
  onCommandsChange,
  type ComposerCommand,
} from "./commands.js";
import {
  attachmentProblem,
  createComposerStore,
  PERMISSION_LABEL,
  promptAgent,
  type ComposerStore,
  type PermissionMode,
} from "./store.js";
import { activeIndex, suggestions, type Suggestion } from "./suggest.js";
import { inputKey, useComposerKeys } from "./useComposerKeys.js";
import { setComposerRect } from "./anchor.js";
import { placeComposer } from "./placement.js";
import { flyDrop } from "./flight.js";
import { chipsFor } from "./chip.js";
import { decideBridge } from "./deciding.js";
import { DecideStrip } from "./DecideStrip.js";
import { toast } from "../surfaces/toasts.js";
import { onComposerAttach, onComposerFiles, withAttached } from "./attach.js";
import {
  agentName,
  dropQuery,
  mentionables,
  mentionQuery,
  mentionRows,
  type Mention,
} from "./mentions.js";
import {
  AgentMenu,
  MentionChip,
  MentionMenu,
  ModeMenu,
  PlusMenu,
  type PlusItem,
} from "./menus.js";
import { ComposerTools } from "./tools.js";
import { useDictation } from "./dictation.js";
import { can } from "../people/roles.js";
import { peopleApi } from "../people/api.js";
import { useThreads } from "../people/threads.js";
import { useRole, useYou } from "../people/useRole.js";
import { tip } from "../surfaces/tips.js";
import { focusCanvas, pulseSelection } from "../regions.js";
import {
  proposes,
  REVIEWER_PLACEHOLDER,
  reviewerHint,
  reviewerNotes,
  reviewerSendLabel,
} from "./review.js";

/** The editor's root (`.ed`), which the composer is placed in: its parent is the default chrome's `display: contents` wrapper (#1192), which has no box. */
const editorRoot = (el: HTMLElement | null | undefined): HTMLElement | null =>
  el?.closest<HTMLElement>(".ed") ?? el?.parentElement ?? null;
export { registerCommand, type ComposerCommand } from "./commands.js";
export { useComposerAnchor, type ComposerRect } from "./anchor.js";
export type { Mention, MentionKind } from "./mentions.js";

/** One target of a prompt: an element on a frame (CM-4), a frame, or the whole screen when the chip was removed. */
export interface PromptTarget {
  frameId: string | null;
  name: string;
  /** The selected element, when the target is one: where it is written, as the overlay found it. */
  element?: Pick<ElementRef, "src" | "name" | "isComponent" | "usage" | "box">;
  /** C07 (#1413): the target is a shared section of an HTML/CSS site (`site-header`): the change is to every page. */
  section?: string;
}

/** What the composer sends for one target. Several targets send one each (#559, "one prompt over many targets"). */
export interface ComposerPrompt {
  text: string;
  target: PromptTarget;
  /** The run's leash (CM-3e). */
  mode: PermissionMode;
  /** CM-7: ask for three options. */
  x3: boolean;
  /** CM-8: the agent that runs it ("claude", "codex", "cursor", or "all" for mixed options). */
  agent: string;
  /** CM-5: the picked mentions, sent as context. */
  mentions: Mention[];
  /** Plan first: propose a plan and ask before editing. */
  plan?: boolean;
  /** CM-6: the attached reference images, base64. */
  images?: Array<{ mediaType: string; data: string; name?: string }>;
  /** RN-11: the target's frame for the check pass (size, its states, the screens Used on names), as sent. */
  view?: RunView;
  /**
   * SR-3: every live frame's page srcs (`inspa:page-srcs`, by frame id) when the prompt left, so the host can tell a
   * screen's own files from the shell every screen shares (the runtime fallback for routes with no page found).
   */
  pageSrcs?: Readonly<Record<string, readonly string[]>>;
  /**
   * SR-3: the same srcs as they are now. A frame reports its srcs a moment after it draws, so a prompt sent (or a queued
   * one going) before then reads them here when it leaves, instead of the snapshot's empty list.
   */
  pageSrcsNow?: () => Readonly<Record<string, readonly string[]>>;
  /** SR-3: the page the target's frame landed on when it isn't the screen's route; the prompt is about that page. */
  landed?: string;
}

/** The host's composer commands, beside the editor's own (the host passes them in the same `commands`). */
export interface ComposerCommands {
  /** Sends one prompt to the agent; resolves when its run is done. Left out: no agent connected (state 5). */
  prompt?: (p: ComposerPrompt) => Promise<void> | void;
  /** The connected agent's name (CM-8), "Claude Code" when the host doesn't say. */
  agentName?: string;
  /** CM-8: the connected agents' ids; left out, every agent is offered. */
  connectedAgents?: readonly string[];
  /** The agent's own sign-in hint when it is signed out (`signInHint`), said verbatim in the no-agent row (ON-4). */
  signInFix?: string;
  /** Read the agent's sign-in again ("Check again" after signing in). */
  recheckAgent?: () => void;
  /**
   * Sign in (#1442): the daemon runs the agent's own login (or gives it `apiKey` to store); resolves once it ended and
   * the sign-in was read again, so the composer connects with no reload. Left out when the host can't sign in.
   */
  signIn?: (apiKey?: string) => Promise<void>;
  /** CM-3b: this project's skills, then the team's, listed after the built-in commands when / is typed. */
  skills?: ReadonlyArray<{
    name: string;
    description: string;
    source: "project" | "team";
  }>;
  /** CM-8: today's agent spend against the cap, in dollars. */
  agentSpend?: { today: number; cap?: number };
  /** CM-3c: what the host can mention (tokens, components, files, MCP resources); screens and agents are the editor's. */
  mentionables?: () => readonly Mention[];
  /**
   * CM-3c: called back when `mentionables` has new entries (the host fetches them once, after the editor opens), so an
   * @ list already open shows them without another key. Returns the unsubscribe.
   */
  onMentionables?: (changed: () => void) => () => void;
  /** CM-3a / CM-6: attach a file or image (⌘U), or the files dropped on the composer. */
  attach?: (files?: readonly File[]) => void;
  /** CM-3a: paste the clipboard as a reference (⌘⇧V). */
  pasteReference?: () => void;
  /** CM-3a: a screenshot of the selection as rendered. */
  screenshot?: (target: PromptTarget) => Promise<Blob>;
  /** CM-3a: the connected MCP tools. */
  mcpTools?: readonly { id: string; name: string }[];
  /** CM-1 / CM-10: offline, prompts queue locally. */
  offline?: boolean;
}

// V3-08: the capsule is 520 (360 under 1280 px) with the tools segment inside it, so the field may be narrow.
const MIN_INPUT = 160;

function useCommandList(): readonly ComposerCommand[] {
  const ref = useRef<readonly ComposerCommand[]>(commandList());
  const subscribe = useCallback(
    (cb: () => void) =>
      onCommandsChange(() => {
        ref.current = commandList();
        cb();
      }),
    [],
  );
  return useSyncExternalStore(subscribe, () => ref.current);
}

/**
 * The targets (CM-4): the selected elements, each by its name, else the selected frames, each by its screen name.
 * Selecting an element selects its frame too, so the elements replace their frames rather than add to them. With
 * `screens`, the element chip was taken off (⌫): the prompt goes to the screens the elements are on.
 */
export function targetsFor(
  selection: readonly string[],
  frames: readonly Frame[],
  elements: readonly ElementRef[] = [],
  screens = false,
): PromptTarget[] {
  const live = elements.filter((e) => frames.some((f) => f.id === e.frameId));
  if (live.length && !screens) {
    return live.map((e) => ({
      frameId: e.frameId,
      name: e.section ?? e.name,
      ...(e.section ? { section: e.section } : {}),
      element: {
        src: e.src,
        name: e.name,
        isComponent: e.isComponent,
        box: e.box,
        ...(e.usage ? { usage: e.usage } : {}),
      },
    }));
  }
  const ids = live.length
    ? [...new Set(live.map((e) => e.frameId))]
    : selection;
  return ids.flatMap((id) => {
    const f = frames.find((x) => x.id === id);
    return f ? [{ frameId: f.id, name: f.name }] : [];
  });
}

/** CM-4: one target reads its name; several read the count ("3 elements", "2 screens"). */
export function chipLabel(targets: readonly PromptTarget[]): string {
  if (!targets.length) return "";
  if (targets.length === 1) return targets[0]!.name;
  return `${targets.length} ${targets.every((t) => t.element) ? "elements" : "screens"}`;
}

/**
 * CM-6: the marks a prompt to `target` takes: those on its frame, when that frame is in the app (a live route). A
 * prompt with no screen, or to a draft, is refused by the host, so it takes none: they stay on the canvas (a draft's
 * marks are its Make this).
 */
/** A prompt's `view` field, left out when there is none. */
const withView = (view: RunView | undefined): { view?: RunView } =>
  view ? { view } : {};

/** Nothing selected (#1134): the prompt still sends, and the agent finds what to change. */
export const NO_TARGET_PLACEHOLDER = "Describe a change, the agent finds where";

/** C07 (#1413): the placeholder with a shared section selected. */
export const SECTION_PLACEHOLDER = "Describe a change to every page";

/** State 1 and 2: the placeholder names what will change. */
export function placeholderFor(
  targets: readonly PromptTarget[],
  canPrompt: boolean,
  reviewer = false,
): string {
  if (reviewer) return REVIEWER_PLACEHOLDER;
  if (!canPrompt) return "Go to a screen, or type / for commands";
  // V3-08 CM-4: the chip names the target, so the placeholder never repeats it (it said "App").
  // #1134: nothing selected is a prompt too; the agent picks what to change and says so on the run's card.
  if (!targets.length) return NO_TARGET_PLACEHOLDER;
  // C07 (#1413): a shared section changes on every page that has it.
  if (targets.length === 1 && targets[0]!.section) return SECTION_PLACEHOLDER;
  return "Describe a change";
}

const NO_ELEMENTS: readonly ElementRef[] = Object.freeze([]);
const noSubscribe = () => () => {};

/** CM-4: the overlay's selected elements, without re-rendering on hover. None when no overlay store is above. */
function useElementSelection(): readonly ElementRef[] {
  const overlay = useContext(OverlayContext);
  return useSyncExternalStore(
    overlay ? overlay.subscribe : noSubscribe,
    () => overlay?.getState().selection ?? NO_ELEMENTS,
  );
}

/**
 * `snapshots` is where the Go to rows' thumbnails come from (CM-11, "places with thumbnails"): the same snapshot tiles
 * the canvas draws its frames with (SH-3). None, the rows show the kit's loading fill.
 */
export function Composer({
  store: storeProp,
  snapshots = NO_SNAPSHOTS,
}: { store?: ComposerStore; snapshots?: SnapshotSource } = {}) {
  const [own] = useState(() => storeProp ?? createComposerStore());
  const store = storeProp ?? own;
  const s = useStore(store);
  // The input box: the capsule's field and, focused, the card. One element, so the swap is a liquid morph.
  const boxRef = useRef<HTMLDivElement>(null);
  const commands = useCommands() as EditorCommands & ComposerCommands;
  const view = useViewApi();
  const frames = useDoc((d) => d.frames);
  const selection = useView((v) => v.selection);
  const drawn = useView((v) => v.drawSelection);
  // SR-3: the focused screen is the prompt's scope; its chip names the route.
  const focused = useView((v) => v.focusedFrame);
  const focusedLanded = useLandedOf(focused, frames);
  const hidden = useView((v) => v.chromeHidden);
  // SF-10: viewing a History step is read-only. The text stays and can be typed; sending waits for Back to now.
  const viewingAt = useView((v) => v.historyViewing?.at ?? null);
  // A draft file (no repo, E14 SY-3): no permission chip (always Visual only), no agent name, Go instead of the arrow.
  const draftFile = useView((v) => v.depth === "draft");
  const built = useCommandList();
  const skillRows = commands.skills;
  const list = useMemo<readonly ComposerCommand[]>(
    () => [
      ...built,
      ...(skillRows ?? []).map((k) => ({
        name: k.name,
        description: `${k.source === "team" ? "team skill" : "skill"}: ${k.description}`,
        skill: true,
        run: () => store.getState().setSkill(k.name),
      })),
    ],
    [built, skillRows, store],
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(0);
  const [right, setRight] = useState(0);
  const [busy, setBusy] = useState(0);
  const [caret, setCaret] = useState(0);
  // Esc on the @ list closes it for that @word (its start); typing another @ opens it again.
  const [dismissed, setDismissed] = useState(-1);

  const canPrompt = !!commands.prompt;
  // A reviewer in a shared session can't prompt: what they write is a comment, and @agent proposes a change (PP-7).
  const role = useRole();
  const you = useYou();
  const reviewer = !can(role, "prompt") && can(role, "comment");
  const [reviewNote, setReviewNote] = useState<string | null>(null);
  const elements = useElementSelection();
  const overlay = useContext(OverlayContext);
  // ⌫ on an element chip sends the prompt to its screen; on a screen chip, to no target.
  // In draw mode the composer shows only the drawn layers' chips: no screen or element targets.
  const drawing = useView((v) => v.draw !== null);
  const [composeTarget, setComposeTarget] = useState<PromptTarget | null>(null);
  const targets = useMemo(
    () =>
      drawing || (s.targetCleared && !elements.length)
        ? []
        : elements.length || selection.length || !composeTarget
          ? targetsFor(selection, frames, elements, s.targetCleared)
          : [composeTarget],
    [selection, frames, elements, s.targetCleared, drawing, composeTarget],
  );
  // The reviewer's note answers one send: new words or a new selection put the live hint back.
  useEffect(() => setReviewNote(null), [s.text, targets]);
  /** The chip's ×: takes that target off the prompt and the canvas selection (nothing is deleted); -1 takes them all. */
  const removeTargets = (indexes: readonly number[]) => {
    setComposeTarget(null);
    const gone = indexes.map((i) => targets[i]!).filter(Boolean);
    const keepEls = elements.filter(
      (e) =>
        !gone.some(
          (t) =>
            t.frameId === e.frameId &&
            (!t.element ||
              (t.element.src === e.src && t.element.name === e.name)),
        ),
    );
    overlay?.getState().setSelection(keepEls);
    // A screen stays selected only while an element of it does, or when it was not the chip taken off.
    const keepFrames = [
      ...new Set([
        ...selection.filter((id) => !gone.some((t) => t.frameId === id)),
        ...keepEls.map((e) => e.frameId),
      ]),
    ];
    view.setState({
      selection: keepFrames,
      selected: keepFrames[0] ?? null,
      focusedFrame: null,
    });
    inputRef.current?.focus();
  };
  const atWord = s.open && !s.goTo ? mentionQuery(s.text, caret) : null;
  const mq = atWord && atWord.start !== dismissed ? atWord : null;
  const hostMentions = commands.mentionables;
  // The host's mentionables can land after the @ list opened (a quick @ on a slow first load): while the list is open,
  // their arrival re-reads it, so the tokens and components show up without another key.
  const [hostRev, setHostRev] = useState(0);
  const hostRead = useRef<readonly Mention[] | undefined>(undefined);
  const onHostMentions = commands.onMentionables;
  const listing = !!mq;
  useEffect(() => {
    if (!listing || !onHostMentions) return;
    const off = onHostMentions(() => setHostRev((n) => n + 1));
    // They may have landed between the render that read them and this subscription.
    if (hostMentions && hostMentions() !== hostRead.current)
      setHostRev((n) => n + 1);
    return off;
  }, [listing, onHostMentions, hostMentions]);
  const mention = useMemo(
    () =>
      mq
        ? mentionRows(
            mentionables(frames, (hostRead.current = hostMentions?.() ?? [])),
            mq.query,
            s.mentions,
          )
        : null,
    // hostRev: hostMentions() has returned more since the last read.
    [mq?.query, mq?.start, frames, hostMentions, s.mentions, hostRev],
  );
  const menu = mention ? "mention" : s.menu === "mention" ? null : s.menu;
  const rows = useMemo(
    () =>
      s.open && !mention && !menu
        ? suggestions({ text: s.text, goTo: s.goTo, commands: list, frames })
        : [],
    [s.open, s.text, s.goTo, list, frames, mention, menu],
  );
  const active = activeIndex(rows, s.active, s.goTo);
  const mentionActive = mention
    ? Math.min(Math.max(s.active, 0), Math.max(mention.rows.length - 1, 0))
    : -1;

  // A new selection brings its chip back.
  // Keyed on which elements, not the array: a hot reload finding the same ones again keeps the chip off.
  const elementKey = elements
    .map((e) => `${e.frameId} ${e.src} ${e.nth}`)
    .join("\n");
  useEffect(() => {
    store.getState().setTargetCleared(false);
    if (elements.length || selection.length) setComposeTarget(null);
  }, [selection, elementKey, elements.length, selection.length, store]);

  // Entering draw mode puts the composer aside: collapsed and blurred, with its draft and chip state kept. The selection
  // stays on screen (V3-04, #1192: picking a tool never drops the selection to put it back later). Leaving restores the
  // composer; a layer drawn meanwhile is the selection then, so the frames and elements let go.
  const aside = useRef<{ open: boolean; targetCleared: boolean } | null>(null);
  useEffect(() => {
    const st = store.getState();
    if (drawing && !aside.current) {
      aside.current = { open: st.open, targetCleared: st.targetCleared };
      st.setOpen(false);
      st.setGoTo(false);
      st.setMenu(null);
      (document.activeElement as HTMLElement | null)?.blur?.();
    } else if (!drawing && aside.current) {
      const was = aside.current;
      aside.current = null;
      const v = view.getState();
      if (v.drawSelection.length) {
        if (v.selection.length || v.selected) v.pickMany([], v.drawSelection);
        return;
      }
      // The chip taken off stays off, and the box as it was.
      setTimeout(() => {
        store.getState().setTargetCleared(was.targetCleared);
        if (was.open) store.getState().setOpen(true);
      }, 0);
    }
  }, [drawing]);

  const focus = useCallback(() => {
    store.getState().setOpen(true);
    inputRef.current?.focus();
  }, [store]);
  // History's Follow up and Ask about this change (C11): the words and the element, ready to send.
  useEffect(
    () =>
      onCompose((r) => {
        const st = store.getState();
        st.setText(r.text);
        for (const m of r.mentions ?? [])
          if (!st.mentions.some((x) => x.kind === m.kind && x.id === m.id))
            st.addMention(m);
        setComposeTarget(r.target ?? null);
        st.setOpen(true);
        requestAnimationFrame(() => inputRef.current?.focus());
      }),
    [store],
  );
  // ⌘K and ⌘P leave a modal sheet (SF-1) alone: focus never goes to the composer under it.
  const isHidden = useCallback(
    () => view.getState().chromeHidden || view.getState().sheet !== null,
    [view],
  );
  useComposerKeys(store, focus, isHidden);
  // Text attached from the canvas (a note's Turn into a prompt, FR-16) lands after what is typed, caret at its end.
  useEffect(
    () =>
      onComposerAttach((text) => {
        const next = withAttached(store.getState().text, text);
        store.getState().setText(next);
        focus();
        requestAnimationFrame(() =>
          inputRef.current?.setSelectionRange(next.length, next.length),
        );
      }),
    [store, focus],
  );
  const minimap = useView((s) => s.minimap);
  usePlacement(wrapRef, setLeft, setRight, minimap);
  useAnchor(wrapRef, hidden, left, right);
  useCardMorph(boxRef, s.open);

  const fly = useCallback(
    (f: Frame) => {
      const host = editorRoot(wrapRef.current);
      const w = host?.clientWidth || window.innerWidth;
      const h = host?.clientHeight || window.innerHeight;
      view.getState().select(f.id);
      createPanelCamera(view, () => ({ w, h })).fly(
        flyTarget(view.getState().camera, f, w, h, null),
      );
    },
    [view],
  );

  // Several targets: one run each, sent in turn until the server-side queue (#556) lands.
  const run = useCallback(
    async (ps: readonly ComposerPrompt[], revert = true) => {
      if (!ps.length || !commands.prompt) return;
      setBusy((n) => n + 1);
      try {
        for (const p of ps) await commands.prompt(p);
      } finally {
        setBusy((n) => n - 1);
        // Auto is this prompt only; a flushed queue already reverted when it was queued.
        if (revert) store.getState().afterRun();
      }
    },
    [store, commands],
  );

  // The reviewer's send: a comment pinned to each selected element, and with @agent a proposal for an editor (PP-7).
  const comment = useCallback(
    async (text: string) => {
      const mentions = store.getState().mentions;
      const notes = reviewerNotes(text, targets, frames);
      if (!notes.length) return setReviewNote("Select something to comment on");
      setReviewNote(null);
      setBusy((n) => n + 1);
      try {
        for (const n of notes) {
          const next = await peopleApi.addNote({ ...n, author: you });
          useThreads.getState().set(next);
          if (!proposes(text, mentions) || !can(role, "propose")) continue;
          const pinned = [...next]
            .reverse()
            .find((x) => x.src === n.src && x.text === n.text);
          await peopleApi.ask({
            from: you,
            role: "Reviewer",
            ...n,
            ...(pinned ? { noteId: pinned.id } : {}),
          });
        }
        store.getState().sent(text);
        await useThreads.getState().load();
      } catch (e) {
        setReviewNote(
          e instanceof Error ? e.message : "That didn't go through",
        );
      } finally {
        setBusy((n) => n - 1);
      }
    },
    [targets, frames, you, role, store],
  );

  /**
   * MO-CM-10, the send gesture: the composer goes to "sending" (the card sinks back into the capsule, focus stays in the
   * input) while one drop of ink flies from the words to the target, re-read every frame in screen space so a camera
   * move can't make it miss; it lands as a ring and the composer is at rest. Reduced motion: no drop, at rest at once.
   */
  const launch = useCallback(
    (words: DOMRect | null, target: PromptTarget) => {
      const st = store.getState();
      st.shapeEvent("send");
      const canvasEl =
        editorRoot(wrapRef.current)?.querySelector<HTMLElement>(".ed-canvas") ??
        null;
      const host = editorRoot(wrapRef.current);
      const frame = target.frameId
        ? frames.find((f) => f.id === target.frameId)
        : undefined;
      const targetBox = () => {
        const c = canvasEl?.getBoundingClientRect();
        const f = frame;
        if (!c || !f) return null;
        const { x, y, zoom } = view.getState().camera;
        const b = target.element?.box ?? {
          x: 0,
          y: 0,
          width: f.w,
          height: f.h,
        };
        return {
          left: c.left + x + (f.x + b.x) * zoom,
          top: c.top + y + (f.y + b.y) * zoom,
          width: b.width * zoom,
          height: b.height * zoom,
        };
      };
      const canvasBox = () => {
        const c = canvasEl?.getBoundingClientRect();
        return c
          ? { left: c.left, top: c.top, width: c.width, height: c.height }
          : { left: 0, top: 0, width: innerWidth, height: innerHeight };
      };
      const reduced = view.getState().reducedMotion;
      if (!words || !host || reduced || !targetBox()) {
        st.shapeEvent("landed");
        return;
      }
      void flyDrop({
        host,
        text: {
          left: words.left,
          top: words.top,
          width: Math.min(words.width, 320),
          height: Math.max(21, Math.min(words.height, 63)),
        },
        target: targetBox,
        canvas: canvasBox,
        reduced,
      }).then(() => store.getState().shapeEvent("landed"));
    },
    [store, frames, view],
  );

  const send = useCallback(
    async (x3: boolean) => {
      const st = store.getState();
      const typed = st.text.trim();
      if (typed && reviewer) return void comment(typed);
      if (!typed || !commands.prompt || viewingAt) return;
      const said = st.skill ? `Use the "${st.skill}" skill: ${typed}` : typed;
      // E16: the drawn layers selected ride with the prompt, as an element selected would.
      const text = said + drawnContext(view.getState().drawSelection);
      const to: PromptTarget[] = targets.length
        ? targets
        : [{ frameId: null, name: "" }];
      // Frozen now, one per target: a queued prompt keeps the selection, mode and agent it was sent with.
      const ps: ComposerPrompt[] = to.map((target) => ({
        text,
        target,
        mode: st.mode,
        x3: x3 || st.x3,
        agent: promptAgent(st),
        mentions: st.mentions,
        ...(st.plan ? { plan: true } : {}),
        ...withView(
          runView(
            frames,
            target.frameId,
            target.element?.src,
            overlay?.getState().srcs,
          ),
        ),
        ...(target.frameId && !target.element && overlay
          ? {
              pageSrcs: overlay.getState().srcs,
              pageSrcsNow: () => overlay.getState().srcs,
            }
          : {}),
        ...landedOf(target.frameId, frames, overlay?.getState().landed),
        images: st.attachments.flatMap((a) =>
          a.status === "attached" && a.data && a.mediaType
            ? [{ mediaType: a.mediaType, data: a.data, name: a.name }]
            : [],
        ),
      }));
      // MO-CM-10: where the words are on screen when they leave (the drop starts there).
      const words = inputRef.current?.getBoundingClientRect() ?? null;
      setComposeTarget(null);
      st.sent(text);
      if (commands.offline) {
        // CM-1 / CM-10 offline: prompts queue locally and go, in order, once the connection is back.
        st.enqueue(ps);
        st.afterRun();
        return;
      }
      launch(words, to[0]!);
      await run(ps);
    },
    [
      store,
      commands,
      targets,
      run,
      overlay,
      frames,
      reviewer,
      comment,
      viewingAt,
      launch,
    ],
  );

  // Back online: the queue goes, in the order it was sent. takeQueued empties it first, so a re-render can't send twice.
  useEffect(() => {
    if (commands.offline || !commands.prompt || !s.queued.length) return;
    void run(store.getState().takeQueued(), false);
  }, [commands.offline, commands.prompt, s.queued.length, store, run]);

  const pick = useCallback(
    (row: Suggestion | undefined, x3 = false) => {
      if (!row) return;
      const st = store.getState();
      if (row.kind === "prompt") return void send(x3);
      if (row.kind === "place") {
        st.clear();
        fly(row.frame);
        return;
      }
      if (row.command.name === "go-to" && !row.command.run) {
        st.setText("");
        st.setGoTo(true);
        return;
      }
      st.clear();
      row.command.run?.();
    },
    [store, send, fly],
  );

  const pickMention = useCallback(
    (m: Mention) => {
      const st = store.getState();
      const at = mentionQuery(st.text, caret);
      st.addMention(m);
      if (at) {
        st.setText(dropQuery(st.text, at.start, caret));
        setCaret(at.start);
        requestAnimationFrame(() =>
          inputRef.current?.setSelectionRange(at.start, at.start),
        );
      }
      inputRef.current?.focus();
    },
    [store, caret],
  );

  const openMention = useCallback(() => {
    const st = store.getState();
    const t = st.text;
    const next = t && !t.endsWith(" ") ? `${t} @` : `${t}@`;
    st.setMenu(null);
    st.setText(next);
    setCaret(next.length);
    setDismissed(-1);
    inputRef.current?.focus();
    requestAnimationFrame(() =>
      inputRef.current?.setSelectionRange(next.length, next.length),
    );
  }, [store]);

  // Settings › Connections (Decisions 29 Nov, Settings and agents): the host's command, else the editor's own sheet.
  const openConnections = useCallback(() => {
    if (commands.connections) commands.connections();
    else view.getState().openSheet("settings", "connections");
  }, [commands, view]);
  // ON-4: "Sign in to Claude" opens Settings › Agents with its Sign in row focused (C10).
  const openSignIn = useCallback(
    () => view.getState().openSheet("settings", "agents", "signin"),
    [view],
  );

  // CM-6: images from +, ⌘U, paste or drop are read here; a host `attach` (other kinds of file) can still take over.
  const fileRef = useRef<HTMLInputElement>(null);
  const attachFiles = useCallback(
    (files: readonly File[]) => {
      for (const file of files) {
        const st = store.getState();
        const id = `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const name = file.name || "image";
        const problem = attachmentProblem(
          file,
          st.attachments.filter((a) => a.status !== "failed").length,
        );
        if (problem) {
          st.addAttachment({ id, name, status: "failed", error: problem });
          continue;
        }
        st.addAttachment({ id, name, status: "uploading" });
        const r = new FileReader();
        r.onerror = () =>
          store.getState().patchAttachment(id, {
            status: "failed",
            error: "Couldn't read that image.",
          });
        r.onload = () => {
          const src = String(r.result);
          const data = /^data:[^;,]+;base64,(.*)$/.exec(src)?.[1];
          store
            .getState()
            .patchAttachment(
              id,
              data
                ? { status: "attached", src, data, mediaType: file.type }
                : { status: "failed", error: "Couldn't read that image." },
            );
        };
        r.readAsDataURL(file);
      }
    },
    [store],
  );
  // E12 SF-8: files dropped elsewhere on the window come here, as if dropped on the composer.
  useEffect(
    () =>
      onComposerFiles((files) => {
        (commands.attach ?? attachFiles)(files);
        focus();
      }),
    [commands, attachFiles, focus],
  );
  const pickFiles = useCallback(() => fileRef.current?.click(), []);

  const contextPicker = useContextPicker();
  const closeThen = (fn: () => void) => () => {
    store.getState().setMenu(null);
    fn();
  };
  // CM-3a: a row whose host command hasn't landed is left out, never shown disabled.
  const plusItems: PlusItem[] = [];
  plusItems.push({
    id: "attach",
    label: "Attach file or image",
    key: "⌘U",
    run: closeThen(() => (commands.attach ? commands.attach() : pickFiles())),
  });
  plusItems.push({
    id: "context",
    label: "Add context from the project",
    key: "@",
    run: openMention,
  });
  if (contextPicker.pick)
    plusItems.push({
      id: "add-context",
      label: "Add a file to the project's context",
      run: closeThen(contextPicker.pick),
    });
  if (commands.pasteReference)
    plusItems.push({
      id: "paste",
      label: "Paste a reference",
      key: "⌘⇧V",
      run: closeThen(() => commands.pasteReference!()),
    });
  if (commands.screenshot && targets.length)
    plusItems.push({
      id: "screenshot",
      label: "Take a screenshot of the selection",
      run: closeThen(() => {
        const t = targets[0]!;
        void commands.screenshot!(t).then(
          (blob) =>
            attachFiles([
              new File([blob], "screenshot.png", { type: "image/png" }),
            ]),
          (err: unknown) =>
            store.getState().addAttachment({
              id: `att-${Date.now()}`,
              name: "screenshot",
              status: "failed",
              error: err instanceof Error ? err.message : "Couldn't take it.",
            }),
        );
      }),
    });

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    const cmd = e.metaKey || e.ctrlKey;
    if (cmd && !e.altKey && !e.shiftKey && e.code === "KeyU") {
      e.preventDefault();
      if (commands.attach) commands.attach();
      else pickFiles();
      return;
    }
    if (cmd && e.shiftKey && e.code === "KeyV" && commands.pasteReference) {
      e.preventDefault();
      commands.pasteReference();
      return;
    }
    const k = inputKey(
      e,
      s.text,
      el.selectionStart === 0 && el.selectionEnd === 0,
    );
    if (!k || k === "newline") return;
    const st = store.getState();
    if (
      mention &&
      mq &&
      (k === "up" ||
        k === "down" ||
        k === "send" ||
        k === "accept" ||
        k === "leave")
    ) {
      const n = mention.rows.length;
      if (k === "leave") {
        // Esc closes the @ list only; the @word stays as text.
        e.preventDefault();
        setDismissed(mq.start);
        return;
      }
      if (k === "up" || k === "down") {
        e.preventDefault();
        if (n) st.setActive((mentionActive + (k === "up" ? n - 1 : 1)) % n);
        return;
      }
      const m = mention.rows[mentionActive];
      if (m) {
        e.preventDefault();
        pickMention(m);
        return;
      }
    }
    if (menu && menu !== "mention" && k === "leave") {
      e.preventDefault();
      st.setMenu(null);
      return;
    }
    switch (k) {
      case "send":
      case "send-x3":
        e.preventDefault();
        if (rows.length) pick(rows[active], k === "send-x3");
        else if (k === "send-x3" || s.text.trim()) void send(k === "send-x3");
        return;
      case "accept": {
        const row = rows[active];
        if (!row || row.kind === "prompt") return;
        e.preventDefault();
        if (row.kind === "command") st.setText(`/${row.command.name} `);
        else pick(row);
        return;
      }
      case "mode":
        e.preventDefault();
        st.cycleMode();
        return;
      case "recall":
        if (!st.lastPrompt) return;
        e.preventDefault();
        st.setText(st.lastPrompt);
        return;
      case "up":
      case "down":
        if (!rows.length) return;
        e.preventDefault();
        st.setActive(
          (active + (k === "up" ? rows.length - 1 : 1)) % rows.length,
        );
        return;
      case "leave":
        e.preventDefault();
        if (st.goTo) st.setGoTo(false);
        else {
          // V3-04 › Esc rung 2: leave the composer with the draft kept and give the keys back to the canvas. The next
          // Esc is the canvas's (it clears the selection); no Esc ever drops the draft.
          if (!focusCanvas()) el.blur();
          else pulseSelection();
        }
        return;
      case "untarget":
        if (st.goTo) {
          e.preventDefault();
          st.setGoTo(false);
        } else if (st.skill) {
          // ⌫ on the skill chip turns it back into text.
          e.preventDefault();
          const name = st.skill;
          st.setSkill(null);
          st.setText(`/${name} `);
        } else if (st.mentions.length) {
          e.preventDefault();
          st.removeMention(st.mentions[st.mentions.length - 1]!);
        } else if (targets.length && !st.targetCleared) {
          e.preventDefault();
          st.setTargetCleared(true);
        }
        return;
    }
  };

  const onBlur = (e: React.FocusEvent) => {
    // Blur collapses it and keeps the text as a draft; a click inside (a control, a row) keeps it open.
    if (wrapRef.current?.contains(e.relatedTarget as Node | null)) return;
    store.getState().setOpen(false);
    store.getState().setGoTo(false);
    store.getState().setMenu(null);
  };

  // A press outside collapses it even where blur never comes: the canvas swallows the press (no focus change), and a
  // press inside a frame's iframe never reaches this document, but the window loses focus to the iframe.
  const isOpen = s.open;
  useEffect(() => {
    if (!isOpen) return;
    const leave = () => {
      store.getState().setOpen(false);
      store.getState().setGoTo(false);
      store.getState().setMenu(null);
      inputRef.current?.blur();
    };
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node | null)) leave();
    };
    const onWindowBlur = () => {
      if (document.activeElement instanceof HTMLIFrameElement) leave();
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [isOpen, store]);

  // CM-1 dropping a file (dashed ring, "Drop to attach"); CM-6 the drop attaches through the host.
  const dropProps = canPrompt
    ? {
        onDragOver: (e: React.DragEvent) => {
          if (!Array.from(e.dataTransfer?.types ?? []).includes("Files"))
            return;
          e.preventDefault();
          store.getState().setDropping(true);
        },
        onDragLeave: (e: React.DragEvent) => {
          if (wrapRef.current?.contains(e.relatedTarget as Node | null)) return;
          store.getState().setDropping(false);
        },
        onDrop: (e: React.DragEvent) => {
          e.preventDefault();
          store.getState().setDropping(false);
          const files = Array.from(e.dataTransfer?.files ?? []);
          if (files.length) (commands.attach ?? attachFiles)(files);
        },
      }
    : {};

  // ⌘\ (V3-05 MO-ISL-2, 3): hidden with the other islands, not unmounted, so it keeps its draft, takes no input and
  // slides back on glide (editor.css). (Returning early here also skipped the hooks below it.)
  const open = s.open;
  // V3-08 deciding (RN-8): a ×3 run's options waiting for a pick turn the composer into the decide strip; a run decided
  // elsewhere (the tray) puts it back.
  const offer = useStore(decideBridge, (b) => b.offer);
  const bridgePick = useStore(decideBridge, (b) => b.pick);
  const offerId = offer?.runId ?? null;
  useEffect(() => {
    const st = store.getState();
    if (offerId && st.shape !== "deciding") st.shapeEvent("options");
    else if (!offerId && st.shape === "deciding") st.shapeEvent("keep");
  }, [offerId, store]);
  const deciding = s.shape === "deciding" && !!offer;
  const hasText = s.text.trim().length > 0;
  const runsWith = promptAgent(s);
  const agent =
    runsWith === "claude" && commands.agentName
      ? commands.agentName
      : agentName(runsWith);
  const dictation = useDictation(
    useCallback(
      (words: string) => {
        const t = store.getState().text;
        store
          .getState()
          .setText(t && !/\s$/.test(t) ? `${t} ${words}` : t + words);
      },
      [store],
    ),
  );
  const toggleMenu = (m: "plus" | "agent") =>
    store.getState().setMenu(menu === m ? null : m);
  // No agent connected: the picker lists every agent as not connected; each opens Connections (CM-8, "none").
  const connected = canPrompt ? (commands.connectedAgents ?? null) : [];
  const plusButton = (
    <button
      type="button"
      className={`v-cib${menu === "plus" ? " v-cib--on" : ""}`}
      aria-label="Add"
      aria-expanded={menu === "plus"}
      data-testid="composer-plus"
      {...tip("Attach, add context or a reference")}
      onClick={() => toggleMenu("plus")}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M8 3.5v9M3.5 8h9"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
  const agentButton = (
    <button
      type="button"
      className={`v-mod v-mod--agent${menu === "agent" ? " v-mod--open" : ""}`}
      aria-expanded={menu === "agent"}
      aria-haspopup="menu"
      data-testid="composer-agent"
      data-agent={runsWith}
      {...tip("Which agent runs it")}
      onClick={() => toggleMenu("agent")}
    >
      <b>{canPrompt ? agent : "No agent"}</b>
    </button>
  );

  return (
    <div
      className="ed-compwrap"
      ref={wrapRef}
      style={{ left, right }}
      data-testid="composer-wrap"
      data-state={hidden ? "closed" : "open"}
      data-hidden={hidden ? "" : undefined}
      inert={hidden}
      onBlur={onBlur}
      onKeyDown={(e) => {
        // V3-04 › Esc rung 1: a menu opened from the composer's own buttons (+, the agent, the mode) closes first, focus
        // staying on the button that opened it; the composer, its draft and the selection are kept. (In the input,
        // the input's own keys do this.)
        if (e.key !== "Escape" || e.target === inputRef.current || deciding)
          return;
        if (menu && menu !== "mention") {
          e.preventDefault();
          e.stopPropagation();
          store.getState().setMenu(null);
          return;
        }
        // Rung 2 from one of the composer's controls: fold it with the draft kept, the keys back to the canvas.
        if (!store.getState().open) return;
        e.preventDefault();
        e.stopPropagation();
        store.getState().setOpen(false);
        if (focusCanvas()) pulseSelection();
      }}
      {...dropProps}
    >
      {/* V3-08: one island. The tools are the first segment of the composer itself (below), not an island beside it. */}
      {/* V3-04 › Regions: the last F6 region, the composer's own column (its glow fits the composer); it holds the
          suggestions and menus too, so focus there is still the composer's. */}
      <div
        className="ed-ccol"
        role="region"
        aria-label="Composer"
        data-region="composer"
      >
        {open && mention && (
          <MentionMenu
            rows={mention.rows}
            kind={mention.kind}
            active={mentionActive}
            onPick={pickMention}
          />
        )}
        {open && menu === "plus" && (
          <PlusMenu
            items={plusItems}
            tools={commands.mcpTools ?? []}
            onConnect={closeThen(openConnections)}
          />
        )}
        {open && menu === "mode" && !draftFile && (
          <ModeMenu
            mode={s.mode}
            onPick={(m) => {
              store.getState().setMode(m);
              store.getState().setMenu(null);
              inputRef.current?.focus();
            }}
          />
        )}
        {open && menu === "agent" && (
          <AgentMenu
            agent={canPrompt ? s.agent : ""}
            connected={connected}
            spend={commands.agentSpend}
            onPick={(id) => {
              store.getState().setAgent(id);
              store.getState().setMenu(null);
              inputRef.current?.focus();
            }}
            onConnect={closeThen(openConnections)}
          />
        )}
        {open && rows.length > 0 && (
          <div
            className="v-sugg ed-sugg"
            role="listbox"
            id="composer-sugg"
            aria-label="Suggestions"
            data-testid="composer-sugg"
          >
            <ThumbsContext.Provider value={snapshots}>
              {rows.map((row, i) => (
                <Fragment key={rowKey(row)}>
                  {groupOf(row) && groupOf(row) !== groupOf(rows[i - 1]) && (
                    <div
                      className="v-gh"
                      role="presentation"
                      data-testid="composer-group"
                    >
                      {groupOf(row)}
                    </div>
                  )}
                  <SuggestionRow
                    id={`composer-row-${i}`}
                    row={row}
                    on={i === active}
                    canPrompt={canPrompt}
                    reviewer={
                      reviewer ? reviewerSendLabel(s.text, s.mentions) : null
                    }
                    agent={agent}
                    onPick={() => pick(row)}
                  />
                </Fragment>
              ))}
            </ThumbsContext.Provider>
          </div>
        )}
        <div
          className={`v-comp ed-comp${open ? " v-comp--open" : ""}${s.dropping ? " v-comp--drop" : ""}`}
          data-testid="composer"
          data-state={s.shape}
          data-motion="glide"
          data-open={open ? "" : undefined}
          data-offline={commands.offline ? "" : undefined}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) e.preventDefault();
            // Deciding, the strip is the composer: a press on it is the strip's.
            if (!open && !deciding) focus();
          }}
        >
          {/* V3-08 deciding: the capsule becomes the decide strip (the tools and the input step aside, composer.css). */}
          {deciding && offer && (
            <DecideStrip
              key={offer.runId}
              offer={offer}
              pick={bridgePick}
              onDone={(o) => {
                decideBridge.getState().finish(offer.runId);
                store.getState().shapeEvent(o.picked ? "pick" : "keep");
                toast(o.text);
              }}
            />
          )}
          {/* CM-2: the tools segment, divided from the input by a hairline; it steps aside inside the card. */}
          <ComposerTools hidden={open} />
          <div
            ref={boxRef}
            className={open ? "v-cbox" : "v-in"}
            style={{ minWidth: open ? undefined : MIN_INPUT }}
            data-testid="composer-box"
          >
            <div className={open ? "v-ctext" : "ed-cline"} data-counter="">
              {s.goTo && (
                <span className="v-chip2" data-testid="composer-goto">
                  Go to
                </span>
              )}
              {s.dropping && (
                <span className="v-cdrop" data-testid="composer-drop">
                  Drop to attach
                </span>
              )}
              {!s.goTo &&
                targets.length > 0 &&
                // V3-08 CM-3: one chip per kind of target ("StatusPill · 3"), never "App" or a tag (chip.ts); each comes
                // off alone; a count chip past four. The glyph is the chip's kind (data-kind, drawn by CSS).
                chipsFor(targets, frames, focused, focusedLanded)
                  .map((c) => ({
                    chip: c.label,
                    label: c.label,
                    i: c.indexes.length === 1 ? c.indexes[0]! : -1,
                    kind: c.kind,
                    indexes: c.indexes,
                  }))
                  .map(({ chip, label, i, kind, indexes }) => (
                    <span
                      key={`${indexes.join(",")}:${chip}`}
                      className="v-chip2 v-chip2--sel ed-tchip ed-xfade"
                      data-testid="composer-target"
                      data-kind={kind}
                      title={
                        indexes.length > 1
                          ? targets.map((t) => t.name).join(", ")
                          : chip
                      }
                    >
                      {chip}
                      <button
                        type="button"
                        className="ed-chip-x"
                        aria-label={`Remove ${label === "all" ? chip : label}`}
                        {...tip(`Remove ${label === "all" ? chip : label}`)}
                        data-testid="composer-target-x"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onClick={() => removeTargets(i < 0 ? indexes : [i])}
                      >
                        <svg
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          aria-hidden="true"
                        >
                          <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                        </svg>
                      </button>
                    </span>
                  ))}
              {!s.goTo &&
                drawn.map((d) => (
                  <span
                    key={d.id}
                    className="v-chip2 v-chip2--sel"
                    data-testid="composer-draw-chip"
                    title={d.name}
                  >
                    {d.name}
                    <button
                      type="button"
                      className="ed-chip-x"
                      aria-label={`Remove ${d.name}`}
                      {...tip(`Remove ${d.name}`)}
                      data-testid="composer-draw-chip-x"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onClick={() =>
                        view
                          .getState()
                          .setDrawSelection(drawn.filter((x) => x.id !== d.id))
                      }
                    >
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                      </svg>
                    </button>
                  </span>
                ))}
              {!s.goTo && <ContextChips />}
              {contextPicker.input}
              {!s.goTo && s.skill && (
                <span className="v-chip2" data-testid="composer-skill">
                  /{s.skill}
                </span>
              )}
              {!s.goTo &&
                s.mentions.map((m) => (
                  <MentionChip key={`${m.kind}:${m.id}`} m={m} />
                ))}
              {!s.goTo &&
                s.attachments.map((a) => (
                  <span
                    key={a.id}
                    className="v-mention"
                    data-testid="composer-attachment"
                    data-status={a.status}
                    title={a.error ?? a.name}
                  >
                    {a.src && (
                      <img
                        src={a.src}
                        alt=""
                        width={14}
                        height={14}
                        style={{
                          borderRadius: 3,
                          verticalAlign: "middle",
                          marginRight: 4,
                        }}
                      />
                    )}
                    {a.status === "uploading"
                      ? "Reading…"
                      : a.status === "failed"
                        ? `${a.name}: ${a.error}`
                        : a.name}
                    <button
                      type="button"
                      className="v-cib"
                      aria-label={`Remove ${a.name}`}
                      onClick={() => store.getState().removeAttachment(a.id)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              <textarea
                ref={inputRef}
                rows={1}
                value={s.text}
                aria-label="Composer"
                aria-controls={rows.length ? "composer-sugg" : undefined}
                aria-activedescendant={
                  rows.length && active >= 0
                    ? `composer-row-${active}`
                    : undefined
                }
                placeholder={
                  s.goTo
                    ? "A screen"
                    : viewingAt && !reviewer
                      ? viewingPlaceholder(viewingAt)
                      : placeholderFor(targets, canPrompt, reviewer)
                }
                data-testid="composer-input"
                onFocus={() => store.getState().setOpen(true)}
                onChange={(e) => {
                  const at = e.target.selectionStart ?? e.target.value.length;
                  setCaret(at);
                  // A freshly typed @ opens the list again, even where Esc closed it.
                  if (mentionQuery(e.target.value, at)?.query === "")
                    setDismissed(-1);
                  store.getState().setText(e.target.value);
                  // V3-08: typing at rest (focus stayed in the input after a send) rises into the card again.
                  store.getState().shapeEvent("type");
                }}
                onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
                onPaste={(e) => {
                  const imgs = Array.from(e.clipboardData?.files ?? []).filter(
                    (f) => f.type.startsWith("image/"),
                  );
                  if (!imgs.length || !canPrompt) return;
                  e.preventDefault();
                  attachFiles(imgs);
                }}
                onKeyDown={onKeyDown}
              />
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                hidden
                data-testid="composer-file"
                onChange={(e) => {
                  attachFiles(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              {!open && (commands.offline || s.queued.length > 0) && (
                <span className="v-cnote" data-testid="composer-offline-rest">
                  {offlineNote(!!commands.offline, s.queued.length)}
                </span>
              )}
              {!open && <span className="v-chint">⌘K</span>}
            </div>
            {open && reviewer && (
              <div className="v-cctl ed-review" data-testid="composer-review">
                <span
                  className="v-chint"
                  data-testid="composer-review-hint"
                  role="status"
                >
                  {reviewNote ?? reviewerHint(targets, s.text, s.mentions)}
                </span>
                <span className="v-csp" />
                {/* CM-10's Send, ink when there is something to send; it comments, or proposes with @agent. */}
                <button
                  type="button"
                  className={`v-send${hasText && !busy ? "" : " v-send--off"}`}
                  aria-label={reviewerSendLabel(s.text, s.mentions)}
                  {...tip(reviewerSendLabel(s.text, s.mentions))}
                  aria-disabled={!hasText || busy > 0}
                  data-testid="composer-review-send"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void comment(s.text.trim())}
                >
                  <svg viewBox="0 0 14 14" aria-hidden="true">
                    <path
                      d="M7 11.5V2.5M3 6.5l4-4 4 4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            )}
            {open && !canPrompt && !reviewer && (
              <div className="v-cctl ed-noagent" data-testid="composer-noagent">
                {plusButton}
                {agentButton}
                <span className="v-chint" data-testid="composer-signin-fix">
                  {commands.signInFix ??
                    "Commands and search work. To prompt, connect an agent."}
                </span>
                <span className="v-csp" />
                {commands.recheckAgent && (
                  <button
                    type="button"
                    className="v-mod v-mod--agent"
                    data-testid="composer-recheck"
                    onClick={commands.recheckAgent}
                  >
                    <b>Check again</b>
                  </button>
                )}
                <button
                  type="button"
                  className="v-mod v-mod--agent"
                  data-testid="composer-signin"
                  onClick={openSignIn}
                >
                  <b>Sign in to Claude</b>
                </button>
              </div>
            )}
            {open && canPrompt && (
              <div className="v-cctl" data-testid="composer-controls">
                {plusButton}
                {!draftFile && (
                  <button
                    type="button"
                    className={`v-mod${s.mode === "auto" ? " v-mod--auto" : ""}${menu === "mode" ? " v-mod--open" : ""}`}
                    data-testid="composer-mode"
                    data-mode={s.mode}
                    aria-haspopup="menu"
                    aria-expanded={menu === "mode"}
                    {...tip("Permission mode", "⇧Tab")}
                    onClick={() =>
                      store.getState().setMenu(menu === "mode" ? null : "mode")
                    }
                  >
                    {PERMISSION_LABEL[s.mode]}
                  </button>
                )}
                {!draftFile && agentButton}
                <button
                  type="button"
                  className={`v-mod${s.x3 ? " v-mod--on" : ""}`}
                  aria-pressed={s.x3}
                  data-testid="composer-x3"
                  {...tip("Three options", "⌘↵")}
                  onClick={() => store.getState().toggleX3()}
                >
                  ×3
                </button>
                <button
                  type="button"
                  className={`v-mod${s.plan ? " v-mod--on" : ""}`}
                  aria-pressed={s.plan}
                  data-testid="composer-plan"
                  {...tip(
                    "Plan first: the agent shows a plan and asks before it edits",
                  )}
                  onClick={() => store.getState().togglePlan()}
                >
                  Plan
                </button>
                {dictation.supported && (
                  <button
                    type="button"
                    className={`v-cib${dictation.on ? " v-cib--on" : ""}`}
                    aria-label={dictation.on ? "Stop dictation" : "Dictate"}
                    aria-pressed={dictation.on}
                    data-testid="composer-mic"
                    {...tip(
                      dictation.on
                        ? "Stop dictation"
                        : "Dictate, it never sends",
                    )}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={dictation.toggle}
                  >
                    <svg
                      viewBox="0 0 16 16"
                      aria-hidden="true"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    >
                      <rect x="6" y="2" width="4" height="7" rx="2" />
                      <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2" />
                    </svg>
                  </button>
                )}
                {dictation.heard && (
                  <span
                    className="ed-heard"
                    data-testid="composer-heard"
                    aria-live="polite"
                  >
                    {dictation.heard}
                  </span>
                )}
                <span className="v-csp" />
                {(commands.offline || s.queued.length > 0) && (
                  <span className="v-cnote" data-testid="composer-offline">
                    {offlineNote(!!commands.offline, s.queued.length)}
                  </span>
                )}
                <span className="v-chint" data-testid="composer-hint">
                  {busy > 0 && !s.text.trim()
                    ? "Running"
                    : viewingAt
                      ? "Back to now to send"
                      : s.x3
                        ? "↵ 3 options"
                        : "↵ send"}
                </span>
                <button
                  type="button"
                  className={`v-send${hasText && !viewingAt ? "" : " v-send--off"}`}
                  aria-label="Send"
                  aria-disabled={!hasText || !!viewingAt}
                  {...(viewingAt
                    ? tip(viewingPlaceholder(viewingAt))
                    : tip("Send · new line ⇧↵ · three options ⌘↵", "↵"))}
                  data-testid="composer-send"
                  onClick={() => void send(false)}
                >
                  {draftFile ? (
                    "Go"
                  ) : (
                    <svg viewBox="0 0 14 14" aria-hidden="true">
                      <path
                        d="M7 11.5V2.5M3 6.5l4-4 4 4"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** CM-1 / CM-10: what the composer says while offline, and while a queue it took offline is going. */
export function offlineNote(offline: boolean, queued: number): string {
  if (!offline) return queued ? `Sending ${queued} queued` : "";
  return queued ? `Offline · ${queued} queued` : "Offline · prompts queue";
}

function rowKey(row: Suggestion): string {
  return row.kind === "command"
    ? `c:${row.command.name}`
    : row.kind === "place"
      ? `p:${row.frame.id}`
      : "prompt";
}

/** The heading a suggestion sits under (CM-3b): Commands, Skills, Go to; the prompt row has none. */
const groupOf = (row: Suggestion | undefined) =>
  !row || row.kind === "prompt"
    ? null
    : row.kind === "place"
      ? "Go to"
      : row.command.skill
        ? "Skills"
        : "Commands";

function SuggestionRow({
  id,
  row,
  on,
  canPrompt,
  reviewer = null,
  agent,
  onPick,
}: {
  id: string;
  row: Suggestion;
  on: boolean;
  canPrompt: boolean;
  reviewer?: string | null;
  agent: string;
  onPick: () => void;
}) {
  const props = {
    id,
    role: "option" as const,
    "aria-selected": on,
    className: `v-li${on ? " v-li--on" : ""}`,
    "data-kind": row.kind,
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    onClick: onPick,
  };
  if (row.kind === "command") {
    return (
      <div
        {...props}
        data-testid={`composer-row-command-${row.command.name}`}
        title={
          row.command.key
            ? `${row.command.description} (${row.command.key})`
            : undefined
        }
      >
        <span>/{row.command.name}</span>
        <span className="ed-sdesc">{row.command.description}</span>
        {row.command.key && <span className="k2">{row.command.key}</span>}
      </div>
    );
  }
  if (row.kind === "place") {
    return (
      <div {...props} data-testid={`composer-row-place-${row.frame.id}`}>
        <PlaceThumb frame={row.frame} />
        <span>Go to {row.frame.name}</span>
        <span className="r">{row.frame.route || "draft"}</span>
      </div>
    );
  }
  if (reviewer) {
    return (
      <div {...props} data-testid="composer-row-prompt">
        <span className="ed-sprompt">{row.text}</span>
        <span className="r">{reviewer} ↵</span>
      </div>
    );
  }
  return (
    <div
      {...props}
      data-testid="composer-row-prompt"
      aria-disabled={!canPrompt}
    >
      <span className="ed-sprompt">
        {canPrompt ? row.text : "Connect an agent to send this"}
      </span>
      <span className="r">
        {canPrompt ? `Ask ${agent} ↵` : "Settings › Connections"}
      </span>
    </div>
  );
}

/**
 * CM-11: a place's thumbnail, the kit's 44 x 30 `.v-tn`. A screen's is its latest snapshot tile, so it re-shoots after a
 * hot reload; a draft has no tile (the canvas never shoots one), and a screen not shot yet shows the loading fill.
 */
function PlaceThumb({ frame }: { frame: Frame }) {
  const tile = useThumb(frame.id);
  const src = frame.draft ? null : tile;
  if (src)
    return (
      <img
        className="v-tn"
        src={src}
        alt=""
        data-testid="composer-place-thumb"
      />
    );
  return (
    <span
      className="v-tn v-tn--loading"
      aria-hidden="true"
      data-testid="composer-place-thumb"
    />
  );
}

/** CM-1: centred on the canvas area between the open panels, never under them, the navigator or the minimap. */
function usePlacement(
  ref: React.RefObject<HTMLDivElement | null>,
  setLeft: (n: number) => void,
  setRight: (n: number) => void,
  minimap: boolean,
) {
  useLayoutEffect(() => {
    const wrap = ref.current;
    const host = editorRoot(wrap);
    if (!wrap || !host) return;
    const measure = () => {
      const hr = host.getBoundingClientRect();
      // V3-08: centred in the free canvas, between the left island's right edge (the rail, with its panel when one is
      // open) and the inspector's left edge (V3-07: the sheet is only there while it is open).
      const insp = host.querySelector<HTMLElement>(
        ".ed-insp:not([data-hidden])",
      );
      const rightEdge = insp
        ? Math.round(insp.getBoundingClientRect().left - hr.left)
        : hr.width;
      const rail = host.querySelector<HTMLElement>(".ed-rail");
      const leftEdge = rail
        ? Math.max(0, Math.round(rail.getBoundingClientRect().right - hr.left))
        : 0;
      const place = placeComposer({ width: hr.width, leftEdge, rightEdge });
      setLeft(place.left);
      setRight(place.right);
      wrap.style.setProperty("--ed-capsule", `${place.capsule}px`);
    };
    measure();
    // Only the rail's open state and the window's size move it: the camera's per-frame style writes don't.
    const mo = new MutationObserver(measure);
    mo.observe(host, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-open", "data-hidden"],
    });
    // The inspector stays mounted and hides with data-hidden (above); this catches it mounting late.
    const kids = new MutationObserver(measure);
    kids.observe(host, { childList: true });
    // The inspector mounts in the default chrome's wrapper, the composer's own parent (#1192), not in the root.
    if (wrap.parentElement && wrap.parentElement !== host)
      kids.observe(wrap.parentElement, { childList: true });
    const ro =
      typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    const rail = host.querySelector(".ed-rail");
    if (ro && rail) ro.observe(rail);
    for (const el of host.querySelectorAll(".ed-br")) ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      mo.disconnect();
      kids.disconnect();
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref, setLeft, setRight, minimap]);
}

/**
 * V3-01 › morph: the capsule's field rises into the card and sinks back into it on the glide spring (M1: one body
 * moves). The rect at the end of every commit is the next morph's `before`: it is read with the live transform, so a
 * change of mind mid-flight starts from where the box is on screen. Declared after the placement and anchor effects so
 * the box is already where it lands when morph measures it. liquid owns data-state (open: the card, closed: the field).
 */
function useCardMorph(
  ref: React.RefObject<HTMLDivElement | null>,
  open: boolean,
) {
  const before = useRef<DOMRect | null>(null);
  const was = useRef(open);
  const follow = useRef(0);
  const flight = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      before.current = null;
      was.current = open;
      return;
    }
    if (was.current !== open && before.current) {
      const done = liquid.morph(el, before.current, {
        spring: "glide",
        to: open ? "open" : "closed",
        radius: open ? 10 : 9,
      });
      // While it flies no commit happens, so follow it on screen every frame: Esc mid-flight (T-MO-06) then starts
      // from where the box is, not from where this morph began.
      cancelAnimationFrame(follow.current);
      const mine = ++flight.current;
      follow.current = requestAnimationFrame(function track() {
        before.current = el.getBoundingClientRect();
        follow.current = requestAnimationFrame(track);
      });
      void done.then(() => {
        // A later morph (a change of mind) owns the follow now.
        if (flight.current !== mine) return;
        cancelAnimationFrame(follow.current);
        before.current = el.isConnected ? el.getBoundingClientRect() : null;
      });
    } else if (!el.dataset.state) {
      // First paint (or back from hidden chrome): it is simply where it is, no motion.
      el.dataset.state = open ? "open" : "closed";
      el.dataset.motion = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches
        ? "fade"
        : "glide";
    }
    was.current = open;
  });
  // The box's rect as it is on screen, read in the render that flips `open`, while the DOM still shows the old shape
  // (mid-flight that is the morph's current pose). Only then: reading it after every commit forced a synchronous
  // layout in every render of the composer, about 12 ms of each selection change (T-MO-08's ring glide went over 50).
  if (open !== was.current && ref.current)
    before.current = ref.current.getBoundingClientRect();
  useLayoutEffect(() => () => cancelAnimationFrame(follow.current), []);
}

/** CM-1: publishes the capsule's rect for the runs pill (RN-1, `useComposerAnchor()`). */
function useAnchor(
  ref: React.RefObject<HTMLDivElement | null>,
  hidden: boolean,
  left: number,
  right: number,
) {
  useLayoutEffect(() => {
    const comp = ref.current?.querySelector<HTMLElement>(".ed-comp");
    const host = editorRoot(ref.current);
    if (!comp || !host) return setComposerRect(null);
    const write = () => {
      const c = comp.getBoundingClientRect();
      const h = host.getBoundingClientRect();
      // V3-08: one island; the tools segment is inside the capsule, so its edge is the capsule's.
      const left = c.left;
      setComposerRect({
        left: Math.round(left - h.left),
        top: Math.round(c.top - h.top),
        width: Math.round(c.right - left),
        height: Math.round(c.height),
      });
    };
    write();
    const ro =
      typeof ResizeObserver === "function" ? new ResizeObserver(write) : null;
    ro?.observe(comp);
    ro?.observe(host);
    window.addEventListener("resize", write);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", write);
      setComposerRect(null);
    };
    // A panel opening moves the capsule without resizing it, so its placement re-runs this too.
  }, [ref, hidden, left, right]);
}

/** SR-3: `{ landed }` when the target's frame shows a page other than its screen's route. */
function landedOf(
  frameId: string | null,
  frames: readonly Frame[],
  landed: Readonly<Record<string, string>> | undefined,
): { landed?: string } {
  const f = frameId ? frames.find((x) => x.id === frameId) : undefined;
  const drift = f && !f.draft ? driftOf(f.route, landed?.[f.id]) : null;
  return drift ? { landed: drift } : {};
}

const NO_OVERLAY = {
  subscribe: () => () => undefined,
  getState: () => ({ landed: {} as Readonly<Record<string, string>> }),
};

/** SR-3: the page frame `id` landed on when it drifted from its route (for the focused screen's chip). */
function useLandedOf(
  id: string | null,
  frames: readonly Frame[],
): string | undefined {
  const store = useContext(OverlayContext) ?? NO_OVERLAY;
  const at = useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => (id ? store.getState().landed[id] : undefined),
  );
  return landedOf(id, frames, id && at ? { [id]: at } : undefined).landed;
}
