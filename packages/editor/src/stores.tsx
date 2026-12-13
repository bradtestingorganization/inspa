/**
 * The editor's stores in React: one context carries the session, doc and view stores and the host's commands; the
 * hooks read each store in slices, so a component renders again only when what it reads changes. A selector returns
 * a value from the state or a primitive, never a new object per call.
 */
import { createContext, useContext } from "react";
import { useStore } from "zustand";
import type { Decision } from "@inspa/protocol";
import type { DocState, DocStore } from "./doc.js";
import type { CanvasNote, Flow } from "./flow/flows.js";
import type { ToolsHost } from "./present/host.js";
import { fileDepth, type FileDepth, type SessionData, type SessionReader, type SessionStore } from "./session.js";
import type { ViewState, ViewStore } from "./view.js";
import type { SkippedRun, StepShotsView } from "./history/turns.js";

/**
 * What the editor asks the host to do. The editor holds no project state, so every change goes out as a command;
 * a command the host leaves out is shown but disabled (the slice that wires it is named on #312).
 */
export interface EditorCommands {
  /**
   * Screens › Drafts (or Explore) turned on or off (E04 FR-9, E11 RN-8): the host adds or takes away the options that
   * lost a pick, which are off the canvas unless it is on.
   */
  showRejected?: (on: boolean) => void;
  /**
   * DX-12: bring an explore set from an earlier session back onto the canvas (`key` is `<session>/<set>`, from
   * `setEarlierExplorations`). Its drafts stay on that session's own ref; nothing in the project changes.
   */
  bringBackExploration?: (key: string) => void;
  /**
   * E12 SF-9: a native notification while inspa is in the background (a run landed or needs you). The host shows it
   * through its shell and calls `onClick` when it is clicked, after bringing the window forward. Without it a browser
   * host uses the web Notification API.
   */
  notify?: (note: { title: string; body: string; tag: string }, onClick: () => void) => void;
  /** The mark's menu: back to your projects (the launcher). */
  home?: () => void;
  /** The mark's menu (SH-8): Connections, Settings, Keyboard shortcuts, What's new, Send feedback, Quit. */
  connections?: () => void;
  settings?: () => void;
  shortcuts?: () => void;
  whatsNew?: () => void;
  feedback?: () => void;
  /**
   * Send feedback (FB-2, #1535): the redacted report the daemon builds (`GET /api/feedback`, FB-1). With it the menu's
   * Send feedback opens the editor's sheet instead of `feedback`.
   */
  loadFeedback?: () => Promise<import("./feedback/feedback.js").FeedbackReportView>;
  /** The daemon's last crash, offered once (`GET /api/feedback/crash`); null when there is none to offer. */
  loadCrash?: () => Promise<import("./feedback/feedback.js").FeedbackReportView | null>;
  /** Open in GitHub: redact again, build the issue link (`POST /api/feedback/url`) and open it in the browser. Sends nothing else. */
  openFeedback?: (title: string, body: string) => Promise<void>;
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
  /** The session popover (SH-11). Reset asks first. */
  catchUp?: () => void;
  forkSession?: () => void;
  renameSession?: () => void;
  switchSession?: () => void;
  /** The session menu's Switch session list, and the switch (`POST /api/session/switch`). */
  listSessions?: () => Promise<Array<{ id: string; name: string; steps: number; current: boolean }>>;
  switchSessionTo?: (id: string) => void;
  /** History › compare: a step's picture before and after it (the screen, the element close-up pair, what it was shot in). */
  loadStepShots?: (n: number) => Promise<StepShotsView>;
  /** History › one change opened, Code view (repo files only): what step `n` changed, as unified hunks per file (`# file` then the hunks). */
  stepDiff?: (n: number) => Promise<string>;
  /** History and changes (C11, #879): the behaviour changes the designer skipped, oldest first (`GET /api/session/history`). */
  loadSkipped?: () => Promise<readonly SkippedRun[]>;
  resetToMain?: () => void;
  /** Sessions overview (E12 SF-10): every session of the repo as a card, and Open / Rename / Fork / Discard on one. */
  sessionCards?: () => Promise<SessionCardView[]>;
  sessionAct?: (action: "switch" | "rename" | "fork" | "discard", id: string, name?: string) => Promise<void>;
  /** History (SH-12, SF-10): scrub to a step, Undo and Redo (⌘Z, ⌘⇧Z). Steps after the current one stay and redo brings them back. */
  gotoStep?: (n: number) => void;
  /**
   * History and changes (C11, SF-10 rules): revert these steps' changes, keeping every later step. Always one new step
   * (`POST /api/session/revert`), never a rewind. Resolves once the session is read again; rejects with the reason.
   */
  revertSteps?: (ns: readonly number[], opts?: { quiet?: boolean }) => Promise<void>;
  undo?: () => void;
  redo?: () => void;
  /** Presence: where your pointer is on the canvas, in canvas px (null: it left). Throttled by the editor. */
  pointer?: (at: { x: number; y: number } | null) => void;
  /** Presence (SH-14): follow someone (PP-4). */
  follow?: (id: string) => void;
  /** Presence (PP-4): stop following (Esc, a wheel or press on the canvas, a click that flies to someone). */
  unfollow?: () => void;
  /** Share (SH-16). */
  invite?: (email: string) => void;
  sessionRules?: () => void;
  /** Share › Live link (FR-17): the running frames through the relay, while inspa is open. Resolves to the link. */
  liveLink?: () => Promise<string>;
  /** Share › Private link (FR-17): the snapshot kept by inspa Cloud behind sign-in. Cloud only. */
  privateLink?: () => void | Promise<void>;
  /** Share › Snapshot link (FR-17): can this project publish one, and was the one-time public notice accepted. */
  shareSupport?: () => Promise<ShareSupport>;
  /** Share › Snapshot link: build a static copy of the frames and publish it on the project's GitHub Pages. */
  publishSnapshot?: (req: SnapshotRequest) => Promise<SnapshotResult>;
  copyPreviewUrl?: () => void;
  /** The people island: Share, when the host has its own surface for it (else the Share popover opens). */
  share?: () => void;
  /**
   * Export ▾ on an HTML/CSS project (master doc › C07-HtmlCss, Decisions › "HTML/CSS projects", P2-5): the menu the
   * host builds from the targets the server serves, or null (a repo project, or nothing served): then there is no
   * button. `draft` picks the detail lines' words (plain in a draft, file names in a repo file).
   */
  loadExport?: (draft: boolean) => Promise<ExportMenuView | null>;
  /** Runs one export and saves the file; resolves with the sentence to show, or null when one was already running. */
  runExport?: (target: string) => Promise<{ ok: boolean; text: string } | null>;
  /**
   * Send to dev (E12 C09, ⌘⇧↵). With `loadHandoff` the button opens the sheet: the session's changes with their files,
   * the design check, before and after, the PR's state; `sendHandoff` sends the ticked ones; `draftTicket` files one.
   */
  loadHandoff?: () => Promise<HandoffInfo>;
  loadHandoffCheck?: (exclude: number[]) => Promise<HandoffCheck>;
  sendHandoff?: (req: HandoffRequest) => Promise<HandoffResult>;
  draftTicket?: (title: string, note: string) => Promise<{ number: number; url: string }>;
  /** The people island: Send to dev (⌘⇧↵), when there is no sheet. */
  handOff?: () => void;
  /** The empty canvas (SH-6): Add a preview URL, Point at a route. */
  addPreviewUrl?: () => void;
  /** E16: what is drawn on the canvas, read from and written to the canvas document (the workspace's `scene`). */
  loadScene?: () => Promise<unknown | null>;
  saveScene?: (scene: unknown) => void | Promise<void>;
  /** #1600: the stored motion on the canvas scene's elements (layer id → transitions and states), previewed live. */
  loadDraftMotion?: () => Promise<Record<string, unknown>>;
  startDraft?: () => void;
  pointAtRoute?: () => void;
  /** Import (PF "Open anything", #557): Figma on-ramp (in only, never out) and AI-builder projects. */
  figmaStatus?: () => Promise<{ connected: boolean }>;
  figmaConnect?: (token: string) => Promise<void>;
  figmaFrames?: (link: string) => Promise<FigmaFileFrames>;
  /** Frames of a file as lo-fi explore drafts mapped to the repo's components. */
  figmaImportFrames?: (fileKey: string, ids: readonly string[]) => Promise<FigmaImported[]>;
  figmaTokens?: (link: string) => Promise<TokenProposalRow[]>;
  figmaAcceptTokens?: (link: string, names: readonly string[]) => Promise<void>;
  /** An AI-builder project (v0, Lovable, Bolt, Replit, Figma Make): brought in through inspa home (clone or open a folder). */
  importProject?: (req: { builder: string; location: string }) => Promise<void>;
  /** Home › From a prompt: the agent writes the first screens as explore drafts. */
  startFromPrompt?: (prompt: string) => Promise<void>;
  /** Preview URL attach (#851): resolves to a plain-words note on what it needs. */
  addPreviewUrlTo?: (url: string, repo: string) => Promise<string>;
  /** The composer's context chips: what is saved in inspa/context/ (and the draft's own). */
  listContext?: () => Promise<ContextItem[]>;
  /** First run (SH-6): put pages of the app on the canvas ("Add N more"), or a real URL for a route with parameters. */
  addPages?: (paths: readonly string[]) => void;
  /** SH-6 (#1543): close the no-routes card over a first open's one screen, for good (the layout is saved). */
  dismissNoRoutes?: () => void;
  /** Settings › Connections (C10): the agents, the cost caps, inspa's MCP server and the extensions. */
  loadConnections?: () => Promise<ConnectionsInfo>;
  /** Settings: save a change (a cost cap, the default agent). Resolves once it is saved. */
  saveSettings?: (patch: SettingsPatch) => Promise<void>;
  /**
   * Settings › Agents › Client (#278): the clients this person keeps, and which one this project runs under. Null when
   * the daemon keeps no clients (404): the section is not drawn.
   */
  loadClients?: () => Promise<ClientsInfo | null>;
  /** Put this project under a client, or none (null). Resolves with the clients after the change; rejects with a sentence. */
  pickClient?: (id: string | null) => Promise<ClientsInfo | null>;
  /** Settings › Connections › Extensions: open inspa/extensions/ in the file browser. */
  openExtensions?: () => void;
  /**
   * Home (C02), a Full sheet. The folder calls mirror #595's `/api/home/folders` (protocol `commands/home.ts`) one to
   * one; the host wires them once engine registers the route (#314). Each resolves to the folder listing after it.
   */
  loadHome?: () => Promise<HomeInfo>;
  createFolder?: (name: string) => Promise<HomeFolderListing>;
  renameFolder?: (id: string, name: string) => Promise<HomeFolderListing>;
  /** Deletes the folder grouping only: its designs and drafts go back to Unfiled, nothing on disk is touched. */
  deleteFolder?: (id: string) => Promise<HomeFolderListing>;
  /** Files a design or draft into a folder, or back to Unfiled with null. Never changes code. */
  fileItem?: (item: HomeItem, folder: string | null) => Promise<HomeFolderListing>;
  /**
   * Looking after drafts on Home (#1258, protocol `updateHomeDraft`, `duplicateHomeDraft`, `throwAwayHomeDraft` on
   * `/api/home/drafts`). Each resolves once the change is saved (Home loads again after it) and rejects with the
   * route's own sentence.
   */
  renameDraft?: (id: string, name: string) => Promise<void>;
  /** A copy named "<name> copy" with its drawing, intent and context, filed in the same folder. */
  duplicateDraft?: (id: string) => Promise<void>;
  /** Into Recently thrown away for 30 days, restorable. */
  throwAwayDraft?: (id: string) => Promise<void>;
  restoreDraft?: (id: string) => Promise<void>;
  /** Opens a design or draft from Home. */
  openItem?: (item: HomeItem) => void;
  /** Home › Start something new. */
  startNew?: (kind: StartKind) => void;
  /**
   * Home › Add context (`/api/context` POST): saved to the project's inspa/context/ (or with a draft), readable by
   * every agent run. Resolves to the new Context · N and the saved entry (a link's fetched page title, or `note` when
   * its page couldn't be read, #1216).
   */
  addContext?: (project: string, input: ContextInput) => Promise<{ count: number; entry?: AddedContext }>;
  /**
   * The picks History reads for its "Picked <option>" steps and their Why view (DX-2, DX-9; master doc › Decisions
   * log, "Picks in History": there is no Decisions panel): `GET /api/decisions?q=&screen=&component=` (protocol
   * `listDecisionsCommand`), newest first. The daemon searches its cached index.
   */
  loadDecisions?: (query: DecisionQuery) => Promise<Decision[]>;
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
  tools?: ToolsHost;
}

/** Send to dev: one change with the files it touched. */
export interface HandoffStep {
  n: number;
  label: string;
  files: string[];
}

/** One card of the Sessions overview (mirrors the daemon's `GET /api/session/overview`). */
export interface SessionCardView {
  id: string;
  name: string;
  current: boolean;
  changes: number;
  screens: string[];
  /** In words: "Draft", "In review", "Shipped"... */
  label: string;
  status: string;
  openable: boolean;
  check?: { findings: number; contrast: number } | { error: string };
  pr?: { number: number; title?: string };
  changedSinceHandoff: boolean;
}

/** The state of a session's pull request (PrStatusCard). `checks` is passing, failing or running. */
export interface HandoffPr {
  label: string;
  branch?: string;
  number?: number;
  url?: string;
  checks?: "passing" | "failing" | "running";
  changesSince?: number;
}

export interface HandoffInfo {
  steps: HandoffStep[];
  /** A draft (HTML/CSS): the way out is a zip, not a branch. */
  draft: boolean;
  /** The picture of the whole session, when the daemon has shot it. */
  shots?: { before?: string; after?: string };
  pr?: HandoffPr;
}

/** The design check of the ticked changes, as lines to read. `error` is why it couldn't run. */
export interface HandoffCheck {
  lines: string[];
  error?: string;
  /** DX-15: the explore picks the ticked changes make real, in the words the hand-off carries. */
  explored?: HandoffExplored[];
}

/** One explore pick a hand-off makes real (DX-15): its takes, the one picked, criteria, reasons and metric. */
export interface HandoffExplored {
  name: string;
  picked: string;
  takes: string[];
  by?: string;
  criteria: string[];
  why?: string;
  notPicked: Array<{ option: string; reasons: string[] }>;
  metric?: string;
}

/** The Export ▾ menu as plain data (C07): one item per served target, then the Cloud line (when connected) and the note. */
export interface ExportMenuView {
  items: readonly { target: string; label: string; detail: string }[];
  cloud: string | null;
  note: string;
}

export interface HandoffRequest {
  exclude: number[];
  notes: string;
  /**
   * "pr": branch and pull request (or a compare page); "zip": a download; "push" ("I ship code" only, Terms › I ship
   * code): the branch pushed with no pull request, the request one click away (#1067, #722).
   */
  kind: "pr" | "zip" | "push";
  commitPerStep?: boolean;
}

export interface HandoffResult {
  /** One plain sentence for the result. */
  text: string;
  url?: string;
  urlLabel?: string;
  /** Manual steps when no PR could be opened. */
  manual?: string;
}

/** What a decisions search sends: a word from a reason, and the screen or component filter. */
export interface DecisionQuery {
  q?: string;
  screen?: string;
  component?: string;
}

/** A design or a draft on Home, as `/api/home/folders` names it: `project` is the folder that holds it. */
export type HomeItem = { kind: "design"; project: string; design: string } | { kind: "draft"; project: string; draft: string };

export interface HomeFolder {
  id: string;
  name: string;
  createdAt: string;
  count: number;
}

/** `GET /api/home/folders`: folders, and what each holds. Unfiled is everything Home shows that is in no folder. */
export interface HomeFolderListing {
  folders: HomeFolder[];
  items: Record<string, HomeItem[]>;
}

/** One piece of a project's or draft's context, as Home's search reads it (#1242). */
export interface HomeContextEntry {
  name: string;
  kind: "file" | "link" | "transcript" | "doc";
  title: string;
  /** A transcript's or doc's first 2 KB; none for a file or link. */
  excerpt?: string;
}

/** One project on Home: one per repo, with its designs. */
export interface HomeProject {
  /** The folder that holds it, the key HomeItem.project uses. */
  id: string;
  name: string;
  /** "localhost:5173 · Vite + React". */
  detail?: string;
  /** Context · N: what is in its inspa/context/. */
  context: number;
  /** Its context, for search (#1242). */
  contextEntries?: HomeContextEntry[];
  /** Add context can save to it (the open project; another one's context arrives with #314). */
  canAddContext?: boolean;
  designs: Array<{
    id: string;
    name: string;
    detail?: string;
    lastOpened?: string;
  }>;
}

/** A draft: a canvas not linked to a repo. */
export interface HomeDraft {
  project: string;
  id: string;
  name: string;
  detail?: string;
  lastOpened?: string;
  context?: number;
  /** Its own context, for search (#1242). */
  contextEntries?: HomeContextEntry[];
}

/** A draft in Recently thrown away (#1258): restorable until `expiresAt`. */
export interface ThrownAwayDraft extends HomeDraft {
  thrownAwayAt: string;
  expiresAt: string;
}

export interface HomeInfo extends HomeFolderListing {
  projects: HomeProject[];
  drafts: HomeDraft[];
  /** Recently thrown away (#1258); absent from a host that can't throw drafts away. */
  thrownAway?: ThrownAwayDraft[];
}

export type StartKind = "blank" | "prompt" | "import" | "open";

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

/** One agent inspa can drive (C10): Claude Code, Codex, Cursor. */
export interface AgentConnection {
  id: string;
  name: string;
  connected: boolean;
  /** What it does, one line ("Over MCP · runs your prompts by default"). */
  detail?: string;
  /** Today's spend in dollars, when known. */
  spentToday?: number;
}

/** One client in Settings › Agents › Client (#278). Never a key: keys stay with the daemon. */
export interface ClientChoice {
  id: string;
  name: string;
  /** The agent its runs use ("claude · opus"), when the client sets one. */
  agent?: string;
  /** One line about its house rules, when it has any. */
  rules?: string;
}

/** The clients, and which one this project runs under (null: the project's own settings). */
export interface ClientsInfo {
  current: string | null;
  clients: ClientChoice[];
}

export interface ConnectionsInfo {
  agents: AgentConnection[];
  /** The agent that runs prompts by default. */
  defaultAgent?: string;
  /** The daily cost cap per agent, in dollars. */
  costCaps: Record<string, number>;
  /** DA-6: the Live URL a call with no fixture passes through to (Settings › Connections › Data). */
  liveUrl?: string;
  /** inspa as an MCP server: running, or not known yet (the engine gap on #314). */
  mcp: "running" | "stopped" | "unknown";
  /** From inspa/extensions/: critics, checks, house rules. */
  extensions: Array<{ name: string; kind: string }>;
}

/** Share › Snapshot link (FR-17, `GET /api/share/snapshot`), in the editor's words. */
export interface ShareSupport {
  /** A snapshot can be published here (or will work once Pages is turned on). */
  snapshot: boolean;
  /** Why not, as a plain sentence to show, when `snapshot` is false. Live and Private links still work. */
  reason?: string;
  /** The one-time notice ("Pages sites are public by URL") was accepted for this project. Remembered by the host. */
  noticeAccepted: boolean;
  /** The notice to ask once per project. */
  notice: string;
}

/** One screen of a snapshot: its name, route (root-absolute), state query and size. */
export interface SnapshotFrame {
  name: string;
  route: string;
  search?: string;
  width?: number;
  height?: number;
}

/**
 * One draft frame of a snapshot (DX-3, #1197): a screen draft or an explore draft has no route in the built app, so
 * the host takes a picture of its harness page (`route`, on the app) and the link shows it at a lo-fi look.
 */
export interface SnapshotDraft {
  /** Letters, digits, `-` and `_`: the picture's file name. */
  id: string;
  name: string;
  /** The harness page, root-absolute: `/__inspa/component?name=...` or `/__inspa/proto/<slug>`. */
  route: string;
  width?: number;
  height?: number;
}

export interface SnapshotRequest {
  title: string;
  frames: SnapshotFrame[];
  /** Draft frames, shown side by side as lo-fi pictures. */
  drafts?: SnapshotDraft[];
  /** The designer accepted the public notice just now. */
  acceptNotice?: boolean;
}

/** A published snapshot's link (null until Pages is on, with `note` saying what's left), or why it didn't publish. */
export type SnapshotResult = { ok: true; url: string | null; note?: string } | { ok: false; message: string; needsNotice?: boolean; notice?: string };

export interface SettingsPatch {
  /** One agent's daily cost cap; `dollars: null` removes that agent's cap. */
  costCap?: { agent: string; dollars: number | null };
  defaultAgent?: string;
  /** DA-6: the Live URL; `null` removes it. */
  liveUrl?: string | null;
}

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

/** A frame the Import sheet can pick from a Figma file. */
export interface FigmaFileFrames {
  fileKey: string;
  name: string;
  frames: Array<{ id: string; name: string; page: string; thumb?: string }>;
  total: number;
}

/** One frame brought in: the explore draft and how its layers mapped. */
export interface FigmaImported {
  draft: string;
  name: string;
  mapped: Array<{
    name: string;
    component: string;
    via: "code-connect" | "component" | "component-set" | "layer-name";
  }>;
  unmapped: Array<{ name: string; type: string }>;
  score: number;
}

/** A Figma variable against the repo's tokens (core's TokenProposal). */
export interface TokenProposalRow {
  figma: string;
  name: string;
  value: string;
  status: "new" | "changed" | "conflict" | "same";
  current?: string;
  reason?: string;
}
