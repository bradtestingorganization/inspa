/**
 * The editor's stores in React: one context carries the session, doc and view stores and the host's commands; the
 * hooks read each store in slices, so a component renders again only when what it reads changes. A selector returns
 * a value from the state or a primitive, never a new object per call.
 */
import { createContext, useContext } from "react";
import { useStore } from "zustand";
import type {
  DesignComparison,
  DesignUpdates,
  HandoffStatus,
  PublishReply,
  PutInPicks,
  PutInPlan,
  SharedLinkDetail,
  SharePage,
  ShareState,
} from "@inspa/protocol";
import type { DocState, DocStore } from "./doc.js";
import type { CanvasNote, Flow } from "./flow/flows.js";
import { fileDepth, type FileDepth, type SessionData, type SessionReader, type SessionStore } from "./session.js";
import type { ViewState, ViewStore } from "./view.js";
import type { DeleteCommands } from "./deletes/deletes.js";
import type { PrototypeCommands } from "./drafts/prototypes.js";
import type { ReviewCommands } from "./panels/review-store.js";
import type { StepShotsView } from "./history/turns.js";

/**
 * What the editor asks the host to do. The editor holds no project state, so every change goes out as a command;
 * a command the host leaves out is shown but disabled (the slice that wires it is named on #312).
 */
export interface EditorCommands {
  /**
   * E12 SF-9: a native notification while inspa is in the background (a run landed or needs you). The host shows it
   * through its shell and calls `onClick` when it is clicked, after bringing the window forward. Without it a browser
   * host uses the web Notification API.
   */
  notify?: (note: { title: string; body: string; tag: string }, onClick: () => void) => void;
  /** The mark's menu: back to your projects (the launcher). */
  home?: () => void;
  /** The mark's menu (SH-8): Connections, Settings, Keyboard shortcuts, Help, Quit. */
  connections?: () => void;
  settings?: () => void;
  shortcuts?: () => void;
  quit?: () => void;
  /**
   * The project popover (SH-9): switch to a recent project, open a folder. A folder dropped on the window (E12 SF-8)
   * passes what the drop knows: its name, and its path when the host's File carries one; with no path the host asks.
   */
  switchProject?: (id: string) => void;
  openFolder?: (folder?: { name: string; path?: string }) => void;
  /** The app status popover (SH-10): start a stopped app, restart the dev server, open it in a terminal. */
  startApp?: () => void;
  restartApp?: () => void;
  openTerminal?: () => void;
  /** Deleting a page, a prototype, a component or a chat. */
  deletes?: DeleteCommands;
  /** The designs menu, New design and Compare. Each rejects with a sentence. */
  designs?: DesignCommands;
  /** Prototypes: save their steps and links, more versions, and into the app. */
  prototypes?: PrototypeCommands;
  /** History › compare: a step's picture before and after it (the screen, the element close-up pair, what it was shot in). */
  loadStepShots?: (n: number) => Promise<StepShotsView>;
  /** History: brings back how it was after step `n`, one that was undone. Resolves to the step the files were at; rejects with the reason. */
  gotoStep?: (n: number) => Promise<number>;
  /**
   * History and changes (C11, SF-10 rules): revert these steps' changes, keeping every later step. Always one new step
   * (`POST /api/session/revert`), never a rewind. Resolves once the session is read again; rejects with the reason.
   */
  revertSteps?: (ns: readonly number[], opts?: { quiet?: boolean }) => Promise<void>;
  /** Undo and Redo of the session's steps (⌘Z, ⌘⇧Z). A promise settles once the session is read again. */
  undo?: () => unknown;
  redo?: () => unknown;
  /** Presence: where your pointer is on the canvas, in canvas px (null: it left). Throttled by the editor. */
  pointer?: (at: { x: number; y: number } | null) => void;
  /** Presence (SH-14): follow someone (PP-4). */
  follow?: (id: string) => void;
  /** Presence (PP-4): stop following (Esc, a wheel or press on the canvas, a click that flies to someone). */
  unfollow?: () => void;
  /** Export: the ways to take the work out besides a pull request. */
  exports?: ExportCommands;
  share?: ShareCommands;
  /** Create PR (⌘⇧↵): what the open design would send, or to whom for an HTML/CSS project. */
  loadHandoff?: () => Promise<HandoffInfo>;
  /** Where the pull request goes, how far the one being created is and what came of it; the daemon keeps it. */
  handoffStatus?: () => Promise<HandoffStatus>;
  /** Another design that changes one of these pages and is not merged, if any. */
  handoffOverlap?: (routes: string[]) => Promise<{ design: string; route: string } | null>;
  /** Resolves when it is over; `handoffStatus` has the result. */
  sendHandoff?: (req: HandoffRequest) => Promise<void>;
  /** Starts GitHub's own sign-in; `handoffStatus` has its code. */
  connectGithub?: () => Promise<void>;
  /** The comments on the open design's pull request. */
  reviews?: ReviewCommands;
  /** Puts a project that is only on this computer on GitHub (`designs.publish`). */
  publishProject?: (req: { name: string; private: boolean; anyway?: boolean }) => Promise<PublishReply>;
  sendToEngineers?: (req: { title: string; notes: string; to: string }) => Promise<StaticHandoffSent>;
  /** The empty canvas (SH-6): Add a preview URL, Point at a route. */
  addPreviewUrl?: () => void;
  /** E16: what is drawn on the canvas, read from and written to the canvas document (the workspace's `scene`). */
  loadScene?: () => Promise<unknown | null>;
  saveScene?: (scene: unknown) => void | Promise<void>;
  /** #1600: the stored motion on the canvas scene's elements (layer id → transitions and states), previewed live. */
  loadDraftMotion?: () => Promise<Record<string, unknown>>;
  startDraft?: () => void;
  pointAtRoute?: () => void;
  /** Home › From a prompt: the agent writes the first screens as explore drafts. */
  startFromPrompt?: (prompt: string) => Promise<void>;
  /** The composer's context chips: what is saved in inspa/context/ (and the draft's own). */
  listContext?: () => Promise<ContextItem[]>;
  /** First run (SH-6): put pages of the app on the canvas ("Add N more"), or a real URL for a route with parameters. */
  addPages?: (paths: readonly string[]) => void;
  /** A new project's ready-made first pages, and starting from one: it resolves once the page is on the canvas. */
  firstPages?: () => Promise<Array<{ id: string; name: string }>>;
  addFirstPage?: (id: string) => Promise<void>;
  /** SH-6 (#1543): close the no-routes card over a first open's one screen, for good (the layout is saved). */
  dismissNoRoutes?: () => void;
  /**
   * Add context (`/api/context` POST): saved to the project's inspa/context/ (or with a draft), readable by
   * every agent run. Resolves to the new Context · N and the saved entry (a link's fetched page title, or `note` when
   * its page couldn't be read, #1216).
   */
  addContext?: (project: string, input: ContextInput) => Promise<{ count: number; entry?: AddedContext }>;
  /**
   * Canvas notes (E05 FR-16), saved in the shared doc and never in the code. The editor draws the change at once;
   * without `addNote` there is no Add a note and N does nothing.
   */
  addNote?: (note: CanvasNote) => void;
  editNote?: (id: string, text: string) => void;
  removeNote?: (id: string) => void;
  /**
   * An image note (E12 SF-8: an image dropped on empty canvas), its centre at canvas point `at`. The host stores the
   * picture and adds the note (`addNote`'s doc mirror); it says so itself when the picture can't be kept. Without it a
   * dropped image attaches to the prompt, like any other file.
   */
  addImageNote?: (file: File, at: { x: number; y: number }) => Promise<void>;
  /**
   * Flows (E05 FR-14): saves a new flow in `inspa/canvas.json`, shared with the team. Without it the Screens panel's
   * + New is held disabled.
   */
  newFlow?: (flow: Flow) => void;
  /** Deletes a flow from `inspa/canvas.json` by id; its screens stay. Without it the Flows panel offers no Delete flow. */
  removeFlow?: (id: string) => void;
  /** Takes one screen out of a flow (the flow and the screen stay). Saving the whole flow again with `newFlow` puts the step back at its place. */
  removeFlowStep?: (flowId: string, frameId: string) => void;
  /** Export as PNG, and the session's before shots (Changed, hold \): see present/host.ts. */
  /** The host's tools (removed with Area 3). */
}

/** What can be done with designs (`/api/designs`). A `slug` is a design's, or "original". */
export interface DesignCommands {
  /** Makes a design and opens it. `pages` are the addresses of the only pages in it. */
  create: (d: { name: string; from?: string; pages?: string[] }) => Promise<void>;
  /** Opens it: the canvas loads again on its app. */
  open: (slug: string) => Promise<void>;
  rename: (slug: string, name: string) => Promise<void>;
  /** Rejects with `reason: "busy"` while the agent works in it, unless `stop`. */
  remove: (slug: string, stop?: boolean) => Promise<void>;
  /** New commits on the branch it started from. */
  updates: (slug: string) => Promise<DesignUpdates>;
  update: (slug: string) => Promise<void>;
  /** Its app's address, started next to the open one. */
  start: (slug: string) => Promise<string>;
  compare: (a: string, b: string) => Promise<DesignComparison>;
  /** Puts a change of one design into another, in the place of that one's own `over`. */
  copy: (d: { from: string; to: string; steps: number[]; over?: number[] }) => Promise<void>;
  /** What putting it in the person's own app files would do. */
  planPutIn: (slug: string) => Promise<PutInPlan>;
  /** Writes it into those files; `notInstalled` says why the packages it needs aren't there yet. */
  putIn: (slug: string, picks: PutInPicks) => Promise<{ notInstalled?: string }>;
  /** Undoes the last `putIn`. */
  takeOut: (slug: string) => Promise<{ notInstalled?: string }>;
}

export interface ExportInfo {
  /** What a file or folder with the project in it is called. */
  name: string;
  /** Files a patch would hold. */
  changed: number;
  /** The person's Downloads folder. */
  downloads: string;
}

/** `path`: where it was saved. Without one the browser downloaded it, and only it knows where. */
export interface SavedExport {
  name: string;
  path?: string;
}

export interface ExportPicture {
  /** The file's name, before its size. */
  name: string;
  route: string;
  width: number;
  height: number;
  element?: { src: string; usage?: string };
  scale: 1 | 2;
}

/** Each rejects with a sentence. */
export interface ExportCommands {
  info: () => Promise<ExportInfo>;
  picture: (p: ExportPicture) => Promise<SavedExport>;
  patch: () => Promise<SavedExport>;
  zip: () => Promise<SavedExport>;
  /** The code in a new folder inside `into`. */
  folder: (into: string) => Promise<SavedExport>;
  /** The computer's own folder dialog, in the desktop app: null when it was cancelled. */
  pickFolder?: () => Promise<string | null>;
  /** Shows what was saved in the computer's file manager. */
  show: (path: string) => Promise<void>;
}

/** Links to the design on Inspa Cloud. Each rejects with a sentence. */
/** What can be changed about a link that is there. */
export interface LinkChange {
  title?: string;
  off?: boolean;
  /** Null takes it off. */
  password?: string | null;
  comments?: boolean;
  history?: boolean;
  /** Null: it always works. */
  expiresAt?: number | null;
  version?: number;
}

export interface ShareCommands {
  state: () => Promise<ShareState>;
  signIn: (action: "start" | "cancel" | "sign-out") => Promise<ShareState>;
  /** Builds the app and puts it at a new link, or at `link` as its next version. */
  create: (o: { pages: SharePage[]; link?: string; title?: string; password?: string; comments?: boolean; note?: string }) => Promise<{
    link: SharedLinkDetail;
    leftOut: string[];
  }>;
  read: (id: string) => Promise<SharedLinkDetail>;
  change: (id: string, to: LinkChange) => Promise<SharedLinkDetail>;
  remove: (id: string) => Promise<void>;
  answer: (id: string, comment: string, body: string) => Promise<SharedLinkDetail>;
  resolve: (id: string, comment: string, resolved: boolean) => Promise<SharedLinkDetail>;
}

export interface HandoffInfo {
  /** The design's name. */
  name: string;
  /** Its changes: what changed, and what it is now when that is known ("Button fill", "ink"). */
  changes: Array<{ label: string; value?: string }>;
  /** The page each change was made on. */
  routes: string[];
  /** An HTML/CSS project: its changes go to the engineers' repository ("" until it is given). */
  engineers?: { repo: string };
}

export interface HandoffRequest {
  title: string;
  notes: string;
  /** Before and after pictures. */
  pictures: boolean;
  draft: boolean;
  /** Only push the branch; a pull request open on it gets the changes. */
  push?: boolean;
}

/** What an HTML/CSS project sent: the folder it is in, and the issue's address. */
export interface StaticHandoffSent {
  rel: string;
  url?: string;
}

/** What Add context saved (protocol `addContextCommand` response `entry`). */
export interface AddedContext {
  name: string;
  kind: ContextInput["kind"];
  title: string;
  /** A link whose page couldn't be read: one plain sentence. */
  note?: string;
}

/** What Add context sends (protocol `addContextCommand`). */
export type ContextInput =
  | { kind: "link"; name: string; url: string; draft?: string }
  | {
      kind: "transcript" | "doc";
      name: string;
      content: string;
      draft?: string;
    }
  | { kind: "file"; name: string; contentBase64: string; draft?: string };

interface EditorContextValue {
  session: SessionStore;
  doc: DocStore;
  view: ViewStore;
  commands: EditorCommands;
}

export const EditorContext = createContext<EditorContextValue | null>(null);

function useEditorContext(): EditorContextValue {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error("@inspa/editor: no <Editor> above this component");
  return ctx;
}

/** A slice of the session mirror (read-only: a change goes out as a command). */
export function useSession<U>(selector: (s: SessionData) => U): U {
  return useStore(useEditorContext().session, selector);
}

/** A slice of the canvas document. */
export function useDoc<U>(selector: (s: DocState) => U): U {
  return useStore(useEditorContext().doc, selector);
}

/** A slice of the view state. */
export function useView<U>(selector: (s: ViewState) => U): U {
  return useStore(useEditorContext().view, selector);
}

/** The open file's depth (E14 SY-3): its repo fact plus the person's "I ship code" setting. */
export function useFileDepth(): FileDepth {
  return useView((s) => fileDepth(s.depth, s.shipCode));
}

/** The session store's reading half, to read it from handlers without subscribing. It has no writer (#16). */
export function useSessionApi(): SessionReader {
  return useEditorContext().session;
}

/** The doc store itself, to read it from handlers without subscribing. */
export function useDocApi(): DocStore {
  return useEditorContext().doc;
}

/** The view store itself, to set it from handlers without subscribing. */
export function useViewApi(): ViewStore {
  return useEditorContext().view;
}

export function useCommands(): EditorCommands {
  return useEditorContext().commands;
}

/** One saved piece of context (inspa/context/), as the composer's chips name it. */
export interface ContextItem {
  name: string;
  kind: "file" | "link" | "transcript" | "doc";
  title: string;
}
