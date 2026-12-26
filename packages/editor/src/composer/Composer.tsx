/**
 * The composer: one input at the bottom of Chat for prompting the agent (⌘K), commands (/) and going to a page (⌘P).
 * Its control row is attach, where the change goes (your app or a prototype), the agent, and Send, which is Stop while
 * the open chat works and nothing is typed. Three versions are asked for in words ("try three versions") or with ⌘↵.
 *
 * It holds no project state: it reads the doc and view stores and sends through the host's `prompt` command, one
 * prompt per target. Without `prompt` (no agent connected), commands and Go to still work and the prompt row says how
 * to connect, in place. Classes are the kit's (@inspa/kit/composer.css); composer.css only places it.
 */
import { onCompose } from "./compose.js";
import { keyText } from "../keyText.js";
import { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { useStore } from "zustand";
import "@inspa/kit/composer.css";
import { saveForMessage } from "../context/context.js";
import { ContextChip } from "../context/ContextSheet.js";
import "./composer.css";
import type { Frame } from "../doc.js";
import { createPanelCamera } from "../panels/flights.js";
import { flyTarget } from "../panels/geometry.js";
import { driftOf, OverlayContext, type ElementRef } from "../overlay/selection.js";
import { runView, type RunView } from "../runs/checkView.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import { viewingPlaceholder } from "../history/readOnly.js";
import { attachedIn, drawings, drawingPicture, drawingsSent, drawnContext, useDrawings } from "../scene/message.js";
import { canvasScene } from "../scene/canvasScene.js";
import { readScene } from "../scene/yscene.js";
import type { DrawnMark } from "../overlay/drawModel.js";
import { figmaNote, takeFigmaLink, type Scene } from "@inspa/protocol";
import { markFrames, promptMarks } from "./marks.js";
import { ThumbsContext, useThumb } from "../inspector/thumbs.js";
import { NO_SNAPSHOTS, type SnapshotSource } from "../snapshots.js";
import type { EditorCommands } from "../stores.js";
import { commandList, onCommandsChange, type ComposerCommand } from "./commands.js";
import { attachmentProblem, createComposerStore, asksForVersions, MAX_ATTACHMENTS, promptAgent, type ComposerStore, type PermissionMode } from "./store.js";
import { activeIndex, suggestions, type Suggestion } from "./suggest.js";
import { inputKey, useComposerKeys } from "./useComposerKeys.js";
import { flyDrop } from "./flight.js";
import { chipsFor } from "./chip.js";
import { splitReferences } from "../surfaces/drop.js";
import { onComposerAttach, onComposerFiles, withAttached } from "./attach.js";
import { agentName, dropQuery, mentionables, mentionQuery, mentionRows, type Mention } from "./mentions.js";
import { SignIn } from "../settings/Accounts.js";
import { BringFigma } from "../settings/Figma.js";
import { createSetupApi, SetupError } from "../settings/setupApi.js";
import { AgentMenu, EffortBars, EffortMenu, MentionChip, MentionMenu, PlusMenu, WhereMenu, type PlusItem } from "./menus.js";
import { EFFORT_LABEL, useModels } from "./models.js";
import { can } from "../people/roles.js";
import { peopleApi } from "../people/api.js";
import { useThreads } from "../people/threads.js";
import { panelLink } from "../panels/panelLink.js";
import { useRole, useYou } from "../people/useRole.js";
import { tip } from "../surfaces/tips.js";
import { focusCanvas, pulseSelection } from "../regions.js";
import { proposes, REVIEWER_PLACEHOLDER, reviewerHint, reviewerNotes, reviewerSendLabel } from "./review.js";

/** The editor's root (`.ed`), which the composer is placed in: its parent is the default chrome's `display: contents` wrapper (#1192), which has no box. */
const editorRoot = (el: HTMLElement | null | undefined): HTMLElement | null => el?.closest<HTMLElement>(".ed") ?? el?.parentElement ?? null;
export { registerCommand, type ComposerCommand } from "./commands.js";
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
  /** Try the idea as a prototype: nothing goes in the app. */
  prototype?: boolean;
  /** An agent does it in a chat and a copy of its own, while you keep designing. */
  background?: boolean;
  /** CM-6: the attached reference images, base64. */
  images?: Array<{ mediaType: string; data: string; name?: string }>;
  /** CM-6 (#1515): the marks drawn over the target's screen (nothing selected: over the live screens), as sent. */
  marks?: DrawnMark[];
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
  /** CM-8: the agent in use ("claude", "codex"). */
  agent?: string;
  /** The agent in use is signed out: sending a message offers to sign in, in place, and then sends it. */
  signedOut?: boolean;
  /** Read again which agent is in use and whether it can run, after signing in or switching. */
  recheckAgent?: () => void;
  /** CM-3b: this project's skills, then the team's, listed before the built-in commands when / is typed. */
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
export function targetsFor(selection: readonly string[], frames: readonly Frame[], elements: readonly ElementRef[] = [], screens = false): PromptTarget[] {
  const live = elements.filter((e) => frames.some((f) => f.id === e.frameId));
  if (live.length && !screens) {
    return live.map((e) => ({
      frameId: e.frameId,
      name: e.section ?? e.label ?? e.name,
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
  const ids = live.length ? [...new Set(live.map((e) => e.frameId))] : selection;
  return ids.flatMap((id) => {
    const at = frames.find((x) => x.id === id);
    // A version is not in the app until it is kept: a message with one picked is about its page.
    const f = id.startsWith("option-") ? frames.find((x) => x.route === at?.route && !x.draft && !x.id.startsWith("option-")) : at;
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
 * CM-6: the marks a prompt to `targets` takes: the message's drawings on those pages (with none, on every page of the
 * app). One to a prototype takes none.
 */
export function marksFor(
  targets: ReadonlyArray<Pick<PromptTarget, "frameId">>,
  frames: readonly Frame[],
  scene: Scene,
  drawings: readonly string[],
): DrawnMark[] {
  const ids = targets.length ? [...new Set(targets.flatMap((t) => markFrames(t.frameId, frames)))] : markFrames(null, frames);
  return promptMarks({ ...scene, children: { ...scene.children, "": drawings.filter((id) => scene.layers[id]) } }, frames, ids);
}

/** The canvas scene's version: bumps on every change, so the marks chip follows the drawing. */
let sceneRev = 0;
function subscribeScene(cb: () => void): () => void {
  const { doc } = canvasScene();
  const on = () => {
    sceneRev++;
    cb();
  };
  doc.on("afterTransaction", on);
  return () => doc.off("afterTransaction", on);
}
const useSceneRev = () => useSyncExternalStore(subscribeScene, () => sceneRev);

/** A prompt's `view` field, left out when there is none. */
const withView = (view: RunView | undefined): { view?: RunView } => (view ? { view } : {});
/** A prompt's `marks` field, left out when none was drawn. */
const withMarks = (marks: DrawnMark[]): { marks?: DrawnMark[] } => (marks.length ? { marks } : {});

/** C07 (#1413): the placeholder with a shared section selected. */
export const SECTION_PLACEHOLDER = "Describe a change to every page";

/** State 1 and 2: the placeholder names what will change. */
export function placeholderFor(targets: readonly PromptTarget[], canPrompt: boolean, reviewer = false, talking = false): string {
  if (reviewer) return REVIEWER_PLACEHOLDER;
  if (!canPrompt) return "Go to a screen, or type / for commands";
  // C07 (#1413): a shared section changes on every page that has it.
  if (targets.length === 1 && targets[0]!.section) return SECTION_PLACEHOLDER;
  return talking ? "Add to this, or ask something else" : "Describe a change";
}

/** What a design sent without words asks for. */
const BUILD_DESIGN = "Build this design";

const SIGN_IN_EVENT = "inspa:sign-in";
/** Open signing in over the message box, from anywhere in the editor: a message that failed because the agent was signed out. */
export const askToSignIn = (): void => void window.dispatchEvent(new Event(SIGN_IN_EVENT));

const NO_ELEMENTS: readonly ElementRef[] = Object.freeze([]);
const noSubscribe = () => () => {};

/** CM-4: the overlay's selected elements, without re-rendering on hover. None when no overlay store is above. */
function useElementSelection(): readonly ElementRef[] {
  const overlay = useContext(OverlayContext);
  return useSyncExternalStore(overlay ? overlay.subscribe : noSubscribe, () => overlay?.getState().selection ?? NO_ELEMENTS);
}

/**
 * `snapshots` is where the Go to rows' thumbnails come from (CM-11, "places with thumbnails"): the same snapshot tiles
 * the canvas draws its frames with (SH-3). None, the rows show the kit's loading fill.
 */
export function Composer({
  store: storeProp,
  snapshots = NO_SNAPSHOTS,
  talking = false,
  about,
  onStop,
}: {
  store?: ComposerStore;
  snapshots?: SnapshotSource;
  /** The open chat has messages. */
  talking?: boolean;
  /** The prototype the open chat keeps changing, by name. */
  about?: string;
  /** Something is going in the open chat: with nothing typed, Send is Stop. */
  onStop?: () => void;
} = {}) {
  const [own] = useState(() => storeProp ?? createComposerStore());
  const store = storeProp ?? own;
  const s = useStore(store);
  const commands = useCommands() as EditorCommands & ComposerCommands;
  const view = useViewApi();
  const frames = useDoc((d) => d.frames);
  /** A new project with no pages yet. */
  const blank = useDoc((d) => d.pages.blank === true && d.frames.length === 0);
  const selection = useView((v) => v.selection);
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
      // First: the list shows only so many, and the built-in ones have buttons and keys too.
      ...(skillRows ?? []).map((k) => ({
        name: k.name,
        description: `${k.source === "team" ? "team skill" : "skill"}: ${k.description}`,
        skill: true,
        run: () => store.getState().setSkill(k.name),
      })),
      ...built,
    ],
    [built, skillRows, store],
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(0);
  const [caret, setCaret] = useState(0);
  /** Sent here from elsewhere: the box lights up until something is typed or it is left. */
  const [asked, setAsked] = useState(false);
  // Esc on the @ list closes it for that @word (its start); typing another @ opens it again.
  const [dismissed, setDismissed] = useState(-1);

  const canPrompt = !!commands.prompt || !!commands.signedOut;
  const signedIn = useRef(false);
  // Signing in, over the message box: opened by a message sent signed out (`x3` is how it was sent), or by `askToSignIn`.
  const [signingIn, setSigningIn] = useState<{ send: boolean; x3: boolean; refused?: boolean; more?: boolean } | null>(null);
  const setup = useMemo(() => createSetupApi(), []);
  useEffect(() => {
    const ask = () => setSigningIn((now) => now ?? { send: false, x3: false, refused: true });
    window.addEventListener(SIGN_IN_EVENT, ask);
    return () => window.removeEventListener(SIGN_IN_EVENT, ask);
  }, []);
  // Bringing in a Figma design: the card over the message box, for its link, a token, or why it couldn't be read.
  const [bringing, setBringing] = useState<{ link?: string; problem?: string; connect?: boolean } | null>(null);
  const readFigma = useCallback(
    (link: string) => {
      const st = store.getState();
      if (st.attachments.filter((a) => a.status !== "failed").length >= MAX_ATTACHMENTS)
        return setBringing({ link, connect: false, problem: `A message takes up to ${MAX_ATTACHMENTS} pictures and designs. Take one out first.` });
      setBringing(null);
      const id = `figma-${Date.now().toString(36)}`;
      st.addAttachment({ id, name: "Figma design", status: "uploading" });
      requestAnimationFrame(() => inputRef.current?.focus());
      setup.readFigma(link).then(
        ({ picture, ...figma }) =>
          store.getState().patchAttachment(id, {
            status: "attached",
            name: figma.name,
            figma,
            ...(picture ? { ...picture, src: `data:${picture.mediaType};base64,${picture.data}` } : {}),
          }),
        (e: unknown) => {
          // Taken out of the message meanwhile: nothing to say.
          if (!store.getState().attachments.some((a) => a.id === id)) return;
          store.getState().removeAttachment(id);
          setBringing({ link, connect: e instanceof SetupError && e.connect, problem: e instanceof Error ? e.message : String(e) });
        },
      );
    },
    [store, setup],
  );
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
  // CM-6 (#1515): the marks drawn over the target's screen (nothing selected: over the live screens) go with the prompt;
  // their chip counts them, and follows the drawing.
  const drawRev = useSceneRev();
  // drawRev is the scene changing, which marksFor reads.
  const attached = useDrawings((d) => d.attached);
  const drawingCount = useMemo(() => attachedIn(readScene(canvasScene().doc), attached).length, [attached, drawRev]);
  // The reviewer's note answers one send: new words or a new selection put the live hint back.
  useEffect(() => setReviewNote(null), [s.text, targets]);
  /** The chip's ×: takes that target off the prompt and the canvas selection (nothing is deleted); -1 takes them all. */
  const removeTargets = (indexes: readonly number[]) => {
    setComposeTarget(null);
    const gone = indexes.map((i) => targets[i]!).filter(Boolean);
    const keepEls = elements.filter(
      (e) => !gone.some((t) => t.frameId === e.frameId && (!t.element || (t.element.src === e.src && t.element.name === e.name))),
    );
    overlay?.getState().setSelection(keepEls);
    // A screen stays selected only while an element of it does, or when it was not the chip taken off.
    const keepFrames = [...new Set([...selection.filter((id) => !gone.some((t) => t.frameId === id)), ...keepEls.map((e) => e.frameId)])];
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
    if (hostMentions && hostMentions() !== hostRead.current) setHostRev((n) => n + 1);
    return off;
  }, [listing, onHostMentions, hostMentions]);
  const mention = useMemo(
    () => (mq ? mentionRows(mentionables(frames, (hostRead.current = hostMentions?.() ?? [])), mq.query, s.mentions) : null),
    // hostRev: hostMentions() has returned more since the last read.
    [mq?.query, mq?.start, frames, hostMentions, s.mentions, hostRev],
  );
  const menu = mention ? "mention" : s.menu === "mention" ? null : s.menu;
  const rows = useMemo(
    () => (s.open && !mention && !menu ? suggestions({ text: s.text, goTo: s.goTo, commands: list, frames }) : []),
    [s.open, s.text, s.goTo, list, frames, mention, menu],
  );
  const active = activeIndex(rows, s.active, s.goTo);
  const mentionActive = mention ? Math.min(Math.max(s.active, 0), Math.max(mention.rows.length - 1, 0)) : -1;

  // A new selection brings its chip back.
  // Keyed on which elements, not the array: a hot reload finding the same ones again keeps the chip off.
  const elementKey = elements.map((e) => `${e.frameId} ${e.src} ${e.nth}`).join("\n");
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
    // Another part of the left panel may show: Chat comes first, drawn at once so its input can take focus.
    flushSync(() => panelLink(view)?.getState().setOpen("chat"));
    store.getState().setOpen(true);
    inputRef.current?.focus();
  }, [store, view]);
  // History's Follow up and Ask about this change (C11): the words and the element, ready to send.
  useEffect(
    () =>
      onCompose((r) => {
        const st = store.getState();
        if (r.text !== undefined) st.setText(r.text);
        if (r.skill !== undefined) st.setSkill(r.skill);
        for (const m of r.mentions ?? []) if (!st.mentions.some((x) => x.kind === m.kind && x.id === m.id)) st.addMention(m);
        setComposeTarget(r.target ?? null);
        if (r.where) st.setWhere(r.where);
        panelLink(view)?.getState().setOpen("chat");
        st.setOpen(true);
        requestAnimationFrame(() => {
          inputRef.current?.focus();
          if (Object.keys(r).length) setAsked(true);
        });
      }),
    [store, view],
  );
  // ⌘K and ⌘P leave a modal sheet (SF-1) alone: focus never goes to the composer under it.
  const isHidden = useCallback(() => view.getState().chromeHidden || view.getState().sheet !== null, [view]);
  useComposerKeys(store, focus, isHidden);
  // Text attached from the canvas (a note's Turn into a prompt, FR-16) lands after what is typed, caret at its end.
  useEffect(
    () =>
      onComposerAttach((text) => {
        const next = withAttached(store.getState().text, text);
        store.getState().setText(next);
        focus();
        requestAnimationFrame(() => inputRef.current?.setSelectionRange(next.length, next.length));
      }),
    [store, focus],
  );
  const fly = useCallback(
    (f: Frame) => {
      const host = editorRoot(wrapRef.current);
      const w = host?.clientWidth || window.innerWidth;
      const h = host?.clientHeight || window.innerHeight;
      view.getState().select(f.id);
      createPanelCamera(view, () => ({ w, h })).fly(flyTarget(view.getState().camera, f, w, h, null));
    },
    [view],
  );

  // Several targets: one run each, sent in turn until the server-side queue (#556) lands.
  const run = useCallback(
    async (ps: readonly ComposerPrompt[]) => {
      if (!ps.length || !commands.prompt) return;
      setBusy((n) => n + 1);
      try {
        for (const p of ps) await commands.prompt(p);
      } finally {
        setBusy((n) => n - 1);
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
          const pinned = [...next].reverse().find((x) => x.src === n.src && x.text === n.text);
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
        setReviewNote(e instanceof Error ? e.message : "That didn't go through");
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
      const canvasEl = editorRoot(wrapRef.current)?.querySelector<HTMLElement>(".ed-canvas") ?? null;
      const host = editorRoot(wrapRef.current);
      const frame = target.frameId ? frames.find((f) => f.id === target.frameId) : undefined;
      const targetBox = () => {
        const c = canvasEl?.getBoundingClientRect();
        const f = frame;
        if (!c || !f) return null;
        const { x, y, zoom } = view.getState().camera;
        const b = target.element?.box ?? { x: 0, y: 0, width: f.w, height: f.h };
        return { left: c.left + x + (f.x + b.x) * zoom, top: c.top + y + (f.y + b.y) * zoom, width: b.width * zoom, height: b.height * zoom };
      };
      const canvasBox = () => {
        const c = canvasEl?.getBoundingClientRect();
        return c ? { left: c.left, top: c.top, width: c.width, height: c.height } : { left: 0, top: 0, width: innerWidth, height: innerHeight };
      };
      const reduced = view.getState().reducedMotion;
      if (!words || !host || reduced || !targetBox()) {
        st.shapeEvent("landed");
        return;
      }
      void flyDrop({
        host,
        text: { left: words.left, top: words.top, width: Math.min(words.width, 320), height: Math.max(21, Math.min(words.height, 63)) },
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
      const design = st.attachments.some((a) => a.figma);
      const typed = st.text.trim() || (design && !reviewer ? BUILD_DESIGN : "");
      if (typed && reviewer) return void comment(typed);
      if (!typed || viewingAt) return;
      const linked = takeFigmaLink(typed);
      if (linked) {
        st.setText(linked.rest);
        return readFigma(linked.link);
      }
      // Still being read: it would go without it.
      if (st.attachments.some((a) => a.status === "uploading")) return;
      if (!commands.prompt) return void (commands.signedOut && setSigningIn({ send: true, x3 }));
      const said = st.skill ? `Use the "${st.skill}" skill: ${typed}` : typed;
      // E16: the drawn layers selected ride with the prompt, as an element selected would.
      const scene = readScene(canvasScene().doc);
      const with_ = attachedIn(scene, drawings.getState().attached);
      const text = said + drawnContext(scene, with_) + st.attachments.map((a) => (a.figma ? figmaNote(a.figma) : "")).join("");
      const picture = with_.length ? drawingPicture(scene, with_) : null;
      // Nothing picked, and what is drawn is on one page: the message is about that page.
      const on = targets.length ? [] : frames.filter((f) => marksFor([{ frameId: f.id }], frames, scene, with_).length);
      const to: PromptTarget[] = targets.length ? targets : on.length === 1 ? [{ frameId: on[0]!.id, name: on[0]!.name }] : [{ frameId: null, name: "" }];
      // Frozen now, one per target: a queued prompt keeps the selection, mode and agent it was sent with.
      const ps: ComposerPrompt[] = to.map((target) => ({
        text,
        target,
        mode: st.mode,
        x3: x3 || asksForVersions(typed),
        agent: promptAgent(st),
        mentions: st.mentions,
        ...(st.where === "prototype" && !draftFile ? { prototype: true } : {}),
        ...(st.where === "background" && !draftFile ? { background: true } : {}),
        ...withView(runView(frames, target.frameId, target.element?.src, overlay?.getState().srcs)),
        ...(target.frameId && !target.element && overlay ? { pageSrcs: overlay.getState().srcs, pageSrcsNow: () => overlay.getState().srcs } : {}),
        ...landedOf(target.frameId, frames, overlay?.getState().landed),
        ...withMarks(marksFor(target.frameId ? [target] : [], frames, scene, with_)),
        images: [
          ...(picture ? [picture] : []),
          ...st.attachments.flatMap((a) => (a.status === "attached" && a.data && a.mediaType ? [{ mediaType: a.mediaType, data: a.data, name: a.name }] : [])),
        ].slice(0, 4),
      }));
      // MO-CM-10: where the words are on screen when they leave (the drop starts there).
      const words = inputRef.current?.getBoundingClientRect() ?? null;
      setComposeTarget(null);
      st.sent(typed);
      if (with_.length) {
        drawingsSent(with_);
        view.getState().leaveDraw();
        view.getState().setDrawSelection([]);
      }
      if (commands.offline) {
        // CM-1 / CM-10 offline: prompts queue locally and go, in order, once the connection is back.
        st.enqueue(ps);
        return;
      }
      launch(words, to[0]!);
      await run(ps);
    },
    [store, commands, targets, run, overlay, frames, reviewer, comment, viewingAt, launch, draftFile, readFigma],
  );

  // Signed in: the message that was waiting for it goes.
  useEffect(() => {
    if (!signingIn || !commands.prompt || commands.signedOut || !signedIn.current) return;
    signedIn.current = false;
    setSigningIn(null);
    if (signingIn.send) void send(signingIn.x3);
  }, [signingIn, commands.prompt, commands.signedOut, send]);
  useEffect(() => {
    if (commands.agent) store.getState().setAgent(commands.agent);
  }, [commands.agent, store]);

  // Back online: the queue goes, in the order it was sent. takeQueued empties it first, so a re-render can't send twice.
  useEffect(() => {
    if (commands.offline || !commands.prompt || !s.queued.length) return;
    void run(store.getState().takeQueued());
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
        requestAnimationFrame(() => inputRef.current?.setSelectionRange(at.start, at.start));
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
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(next.length, next.length));
  }, [store]);

  // Settings › Connections (Decisions 29 Nov, Settings and agents): the host's command, else the editor's own sheet.
  const openConnections = useCallback(() => {
    if (commands.connections) commands.connections();
    else view.getState().openSheet("settings", "connections");
  }, [commands, view]);
  // CM-6: images from +, ⌘U, paste or drop are read here; a host `attach` (other kinds of file) can still take over.
  const fileRef = useRef<HTMLInputElement>(null);
  const attachFiles = useCallback(
    (files: readonly File[]) => {
      const { attach, context } = commands.context ? splitReferences(files) : { attach: files, context: [] };
      if (context.length) void saveForMessage(commands.context!, context);
      for (const file of attach) {
        const st = store.getState();
        const id = `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const name = file.name || "image";
        const problem = attachmentProblem(file, st.attachments.filter((a) => a.status !== "failed").length);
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
            .patchAttachment(id, data ? { status: "attached", src, data, mediaType: file.type } : { status: "failed", error: "Couldn't read that image." });
        };
        r.readAsDataURL(file);
      }
    },
    [store, commands.context],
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

  const openContext = () => view.getState().openSheet("context");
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
  if (canPrompt && !reviewer) plusItems.push({ id: "figma", label: "Bring in a Figma design", run: closeThen(() => setBringing({})) });
  plusItems.push({
    id: "mention",
    label: "Mention something in the project",
    key: "@",
    run: openMention,
  });
  if (commands.context && !reviewer) plusItems.push({ id: "context", label: "Context: calls, references, briefs", run: closeThen(openContext) });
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
          (blob) => attachFiles([new File([blob], "screenshot.png", { type: "image/png" })]),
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

  // A design needs no words: sent alone, it is to be built.
  const hasText = s.text.trim().length > 0 || (!reviewer && s.attachments.some((a) => a.figma));
  const reading = s.attachments.some((a) => a.status === "uploading");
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
    const k = inputKey(e, s.text, el.selectionStart === 0 && el.selectionEnd === 0);
    if (!k || k === "newline") return;
    const st = store.getState();
    if (mention && mq && (k === "up" || k === "down" || k === "send" || k === "accept" || k === "leave")) {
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
        else if (k === "send-x3" || hasText) void send(k === "send-x3");
        return;
      case "accept": {
        const row = rows[active];
        if (!row || row.kind === "prompt") return;
        e.preventDefault();
        if (row.kind === "command") st.setText(`/${row.command.name} `);
        else pick(row);
        return;
      }
      case "recall":
        if (!st.lastPrompt) return;
        e.preventDefault();
        st.setText(st.lastPrompt);
        return;
      case "up":
      case "down":
        if (!rows.length) return;
        e.preventDefault();
        st.setActive((active + (k === "up" ? rows.length - 1 : 1)) % rows.length);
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
    setAsked(false);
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
          if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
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
  const runsWith = promptAgent(s);
  const agent = runsWith === "claude" && commands.agentName ? commands.agentName : agentName(runsWith);
  const picker = useModels(commands.agent);
  const { name: model, efforts, effort } = picker.models;
  const toggleMenu = (m: "plus" | "where" | "agent" | "effort") => store.getState().setMenu(menu === m ? null : m);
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
          d="M10.5 4.5l-5 5a1.6 1.6 0 0 0 2.3 2.3l5.4-5.4a3 3 0 0 0-4.3-4.3L3.4 7.6a4.4 4.4 0 0 0 6.2 6.2l3.4-3.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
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
      {...tip(model ? `Model, run by ${agent}` : "Which agent runs it")}
      onClick={() => toggleMenu("agent")}
    >
      <b>{model ?? agent}</b>
      {CHEVRON}
    </button>
  );
  // Bars, not the word: the model's name needs the room.
  const effortTitle = `Thinking: ${effort ? EFFORT_LABEL[effort] : "up to the model"}`;
  const effortButton = efforts.length > 0 && (
    <button
      type="button"
      className={`v-cib${menu === "effort" ? " v-cib--on" : ""}`}
      aria-label={effortTitle}
      aria-expanded={menu === "effort"}
      aria-haspopup="menu"
      data-testid="composer-effort"
      {...tip(effortTitle)}
      onClick={() => toggleMenu("effort")}
    >
      <EffortBars effort={effort} />
    </button>
  );

  return (
    <div
      className="ed-compwrap"
      ref={wrapRef}
      data-testid="composer-wrap"
      data-state={hidden ? "closed" : "open"}
      data-hidden={hidden ? "" : undefined}
      inert={hidden}
      onBlur={onBlur}
      onKeyDown={(e) => {
        // V3-04 › Esc rung 1: a menu opened from the composer's own buttons (+, the agent, the mode) closes first, focus
        // staying on the button that opened it; the composer, its draft and the selection are kept. (In the input,
        // the input's own keys do this.)
        if (e.key !== "Escape" || e.target === inputRef.current) return;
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
      {/* V3-04 › Regions: the last F6 region, the composer's own column (its glow fits the composer); it holds the
          suggestions and menus too, so focus there is still the composer's. */}
      <div className="ed-ccol" role="region" aria-label="Composer" data-region="composer">
        {open && mention && <MentionMenu rows={mention.rows} kind={mention.kind} active={mentionActive} onPick={pickMention} />}
        {signingIn && (
          <div className="ed-signin">
            <SignIn
              api={setup}
              refused={!!signingIn.refused}
              more={!!signingIn.more}
              line={
                signingIn.refused
                  ? "You were signed out. Sign in, then try your message again."
                  : signingIn.send
                    ? "Your message goes as soon as you are signed in."
                    : signingIn.more
                      ? "Add one with your own key. Your chat goes on with it from the next message."
                      : "Inspa's chat runs on Claude Code or Codex on your own plan, or on another AI with your own key."
              }
              onReady={() => {
                signedIn.current = true;
                if (!commands.recheckAgent) return setSigningIn(null);
                commands.recheckAgent();
              }}
              onClose={() => {
                setSigningIn(null);
                commands.recheckAgent?.();
                inputRef.current?.focus();
              }}
            />
          </div>
        )}
        {bringing && !signingIn && (
          <div className="ed-signin">
            <BringFigma
              key={`${bringing.link} ${bringing.problem}`}
              api={setup}
              {...bringing}
              onLink={readFigma}
              onClose={() => {
                setBringing(null);
                inputRef.current?.focus();
              }}
            />
          </div>
        )}
        {open && menu === "plus" && <PlusMenu items={plusItems} tools={commands.mcpTools ?? []} onConnect={closeThen(openConnections)} />}
        {open && menu === "where" && (
          <WhereMenu
            where={s.where}
            onPick={(w) => {
              store.getState().setWhere(w);
              store.getState().setMenu(null);
              inputRef.current?.focus();
            }}
          />
        )}
        {open && menu === "effort" && efforts.length > 0 && (
          <EffortMenu
            picker={picker}
            onPicked={() => {
              store.getState().setMenu(null);
              inputRef.current?.focus();
            }}
          />
        )}
        {open && menu === "agent" && (
          <AgentMenu
            setup={setup}
            spend={commands.agentSpend}
            onSwitched={commands.recheckAgent}
            picker={picker}
            onSignIn={(more) => {
              store.getState().setMenu(null);
              setSigningIn({ send: false, x3: false, ...(more ? { more } : {}) });
            }}
            {...(canPrompt
              ? {
                  mode: s.mode,
                  onMode: (m: PermissionMode) => {
                    store.getState().setMode(m);
                    store.getState().setMenu(null);
                    inputRef.current?.focus();
                  },
                }
              : {})}
          />
        )}
        {open && rows.length > 0 && (
          <div className="v-sugg ed-sugg" role="listbox" id="composer-sugg" aria-label="Suggestions" data-testid="composer-sugg">
            <ThumbsContext.Provider value={snapshots}>
              {rows.map((row, i) => (
                <Fragment key={rowKey(row)}>
                  {groupOf(row) && groupOf(row) !== groupOf(rows[i - 1]) && (
                    <div className="v-gh" role="presentation" data-testid="composer-group">
                      {groupOf(row)}
                    </div>
                  )}
                  <SuggestionRow
                    id={`composer-row-${i}`}
                    row={row}
                    on={i === active}
                    canPrompt={canPrompt}
                    reviewer={reviewer ? reviewerSendLabel(s.text, s.mentions) : null}
                    agent={agent}
                    onPick={() => pick(row)}
                  />
                </Fragment>
              ))}
            </ThumbsContext.Provider>
          </div>
        )}
        <div
          className={`v-comp ed-comp v-comp--open${s.dropping ? " v-comp--drop" : ""}`}
          data-testid="composer"
          data-state={s.shape}
          data-motion="glide"
          data-open={open ? "" : undefined}
          data-asked={asked ? "" : undefined}
          data-offline={commands.offline ? "" : undefined}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) e.preventDefault();
            if (!open) focus();
          }}
        >
          <div className="v-cbox" data-testid="composer-box">
            <div className="v-ctext">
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
                  .map((c) => ({ chip: c.label, label: c.label, i: c.indexes.length === 1 ? c.indexes[0]! : -1, kind: c.kind, indexes: c.indexes }))
                  .map(({ chip, label, i, kind, indexes }) => (
                    <span
                      key={`${indexes.join(",")}:${chip}`}
                      className="v-chip2 v-chip2--sel ed-tchip ed-xfade"
                      data-testid="composer-target"
                      data-kind={kind}
                      title={indexes.length > 1 ? targets.map((t) => t.name).join(", ") : chip}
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
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                          <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                        </svg>
                      </button>
                    </span>
                  ))}
              {!s.goTo && about && s.where === "prototype" && !targets.length && (
                <span className="v-chip2 v-chip2--sel ed-tchip" data-testid="composer-prototype">
                  {about}
                </span>
              )}
              {!s.goTo && drawingCount > 0 && (
                <span className="v-chip2 v-chip2--sel ed-tchip" data-testid="composer-drawings">
                  {drawingCount === 1 ? "1 drawing" : `${drawingCount} drawings`}
                  <button
                    type="button"
                    className="ed-chip-x"
                    aria-label="Take the drawings out of the message"
                    {...tip("Take out of the message")}
                    data-testid="composer-drawings-x"
                    onClick={() => drawings.setState({ attached: [] })}
                  >
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                    </svg>
                  </button>
                </span>
              )}
              {!s.goTo && commands.context && <ContextChip onOpen={openContext} />}
              {!s.goTo && s.skill && (
                <span className="v-chip2" data-testid="composer-skill">
                  /{s.skill}
                </span>
              )}
              {!s.goTo && s.mentions.map((m) => <MentionChip key={`${m.kind}:${m.id}`} m={m} />)}
              {!s.goTo &&
                s.attachments.map((a) => (
                  <span key={a.id} className="v-mention" data-testid="composer-attachment" data-status={a.status} title={a.error ?? a.figma?.left ?? a.name}>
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
                      ? a.id.startsWith("figma-")
                        ? "Reading from Figma…"
                        : "Reading…"
                      : a.status === "failed"
                        ? `${a.name}: ${a.error}`
                        : a.name}
                    <button type="button" className="v-cib" aria-label={`Remove ${a.name}`} onClick={() => store.getState().removeAttachment(a.id)}>
                      ×
                    </button>
                  </span>
                ))}
              {!s.goTo &&
                s.attachments.map(
                  (a) =>
                    a.figma?.left && (
                      <span key={a.id} className="v-cnote">
                        {a.figma.left}
                      </span>
                    ),
                )}
              <textarea
                ref={inputRef}
                rows={2}
                value={s.text}
                aria-label="Composer"
                aria-controls={rows.length ? "composer-sugg" : undefined}
                aria-activedescendant={rows.length && active >= 0 ? `composer-row-${active}` : undefined}
                placeholder={
                  s.goTo
                    ? "A screen"
                    : viewingAt && !reviewer
                      ? viewingPlaceholder(viewingAt)
                      : about && s.where === "prototype" && canPrompt
                        ? "Ask for a change"
                        : blank && canPrompt && !reviewer && !talking
                          ? "Describe your first page"
                          : placeholderFor(targets, canPrompt, reviewer, talking)
                }
                data-testid="composer-input"
                onFocus={() => store.getState().setOpen(true)}
                onChange={(e) => {
                  const at = e.target.selectionStart ?? e.target.value.length;
                  setCaret(at);
                  // A freshly typed @ opens the list again, even where Esc closed it.
                  if (mentionQuery(e.target.value, at)?.query === "") setDismissed(-1);
                  setAsked(false);
                  store.getState().setText(e.target.value);
                  // V3-08: typing at rest (focus stayed in the input after a send) rises into the card again.
                  store.getState().shapeEvent("type");
                }}
                onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
                onPaste={(e) => {
                  const imgs = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
                  const linked = imgs.length || !canPrompt || reviewer ? null : takeFigmaLink(e.clipboardData?.getData("text/plain") ?? "");
                  if (linked) {
                    e.preventDefault();
                    const { selectionStart: from, selectionEnd: to, value } = e.currentTarget;
                    store.getState().setText(value.slice(0, from) + linked.rest + value.slice(to));
                    return readFigma(linked.link);
                  }
                  if (!imgs.length || !canPrompt) return;
                  e.preventDefault();
                  attachFiles(imgs);
                }}
                onKeyDown={onKeyDown}
              />
              <input
                ref={fileRef}
                type="file"
                accept={commands.context ? undefined : "image/png,image/jpeg,image/webp"}
                multiple
                hidden
                data-testid="composer-file"
                onChange={(e) => {
                  attachFiles(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
            </div>
            {reviewer && (
              <div className="v-cctl ed-review" data-testid="composer-review">
                <span className="v-chint" data-testid="composer-review-hint" role="status">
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
                    <path d="M7 11.5V2.5M3 6.5l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
            )}
            {canPrompt && (
              <div className="v-cctl" data-testid="composer-controls">
                {plusButton}
                {!draftFile && (
                  <button
                    type="button"
                    className={`v-mod ed-where${menu === "where" ? " v-mod--open" : ""}`}
                    data-testid="composer-where"
                    data-where={s.where}
                    aria-haspopup="menu"
                    aria-expanded={menu === "where"}
                    {...tip("Where it goes")}
                    onClick={() => toggleMenu("where")}
                  >
                    {WHERE_LABEL[s.where]}
                    {CHEVRON}
                  </button>
                )}
                {!draftFile && agentButton}
                {!draftFile && effortButton}
                <span className="v-csp" />
                {(commands.offline || s.queued.length > 0) && (
                  <span className="v-cnote" data-testid="composer-offline">
                    {offlineNote(!!commands.offline, s.queued.length)}
                  </span>
                )}
                {viewingAt && (
                  <span className="v-chint" data-testid="composer-hint">
                    Back to now to send
                  </span>
                )}
                {onStop && !hasText ? (
                  <button type="button" className="v-send" aria-label="Stop" {...tip("Stop", "⌘.")} data-testid="composer-stop" onClick={onStop}>
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
                    </svg>
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`v-send${hasText && !viewingAt && !reading ? "" : " v-send--off"}`}
                    aria-label="Send"
                    aria-disabled={!hasText || !!viewingAt || reading}
                    {...(viewingAt ? tip(viewingPlaceholder(viewingAt)) : tip("Send · new line ⇧↵ · three versions ⌘↵", "↵"))}
                    data-testid="composer-send"
                    onClick={() => void send(false)}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M8 13V3M4 7l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const WHERE_LABEL = { app: "In my app", background: "Background", prototype: "Prototype" } as const;
const CHEVRON = (
  <svg
    viewBox="0 0 16 16"
    width="12"
    height="12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4.5 6.5L8 10l3.5-3.5" />
  </svg>
);

/** CM-1 / CM-10: what the composer says while offline, and while a queue it took offline is going. */
export function offlineNote(offline: boolean, queued: number): string {
  if (!offline) return queued ? "Sending" : "";
  return queued ? `Offline. ${queued === 1 ? "1 message waits" : `${queued} messages wait`}` : "Offline. Messages will wait";
}

function rowKey(row: Suggestion): string {
  return row.kind === "command" ? `c:${row.command.name}` : row.kind === "place" ? `p:${row.frame.id}` : "prompt";
}

/** The heading a suggestion sits under (CM-3b): Commands, Skills, Go to; the prompt row has none. */
const groupOf = (row: Suggestion | undefined) =>
  !row || row.kind === "prompt" ? null : row.kind === "place" ? "Go to" : row.command.skill ? "Skills" : "Commands";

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
        title={row.command.key ? `${row.command.description} (${keyText(row.command.key)})` : undefined}
      >
        <span>/{row.command.name}</span>
        <span className="ed-sdesc">{row.command.description}</span>
        {row.command.key && <span className="k2">{keyText(row.command.key)}</span>}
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
    <div {...props} data-testid="composer-row-prompt" aria-disabled={!canPrompt}>
      <span className="ed-sprompt">{canPrompt ? row.text : "Connect an agent to send this"}</span>
      <span className="r">{canPrompt ? `Ask ${agent} ↵` : "Settings › Connections"}</span>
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
  if (src) return <img className="v-tn" src={src} alt="" data-testid="composer-place-thumb" />;
  return <span className="v-tn v-tn--loading" aria-hidden="true" data-testid="composer-place-thumb" />;
}

/** SR-3: `{ landed }` when the target's frame shows a page other than its screen's route. */
function landedOf(frameId: string | null, frames: readonly Frame[], landed: Readonly<Record<string, string>> | undefined): { landed?: string } {
  const f = frameId ? frames.find((x) => x.id === frameId) : undefined;
  const drift = f && !f.draft ? driftOf(f.route, landed?.[f.id]) : null;
  return drift ? { landed: drift } : {};
}

const NO_OVERLAY = { subscribe: () => () => undefined, getState: () => ({ landed: {} as Readonly<Record<string, string>> }) };

/** SR-3: the page frame `id` landed on when it drifted from its route (for the focused screen's chip). */
function useLandedOf(id: string | null, frames: readonly Frame[]): string | undefined {
  const store = useContext(OverlayContext) ?? NO_OVERLAY;
  const at = useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => (id ? store.getState().landed[id] : undefined),
  );
  return landedOf(id, frames, id && at ? { [id]: at } : undefined).landed;
}
