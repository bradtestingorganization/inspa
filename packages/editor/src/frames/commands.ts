/**
 * The frame commands (#486, master doc › E04 Frames): what a frame asks the host to do. The editor never writes the
 * canvas document itself; it calls these. `move`, `resize` and `rename` are this slice's (FR-1, FR-2); the optional
 * slots are filled by the other slice-2 frame tickets. A command the host leaves out shows its control with
 * `aria-disabled` and the "Coming in the new editor" tooltip, as slice 1 does.
 */
import type { BlankCommands } from "../drafts/blank.js";
import type { SketchDraftMark } from "../drafts/sketchDraft.js";
import type { DataResult } from "./dataGaps.js";
import type { FrameTheme } from "./facts.js";

/** The tooltip on a frame control whose command the host does not offer yet. */
/** What Make this ×3 knows of the screens it may be drawn over (#1366): each live frame's page srcs, by frame id. */
export interface SketchPage {
  srcs: Readonly<Record<string, readonly string[]>>;
}

export const COMING_SOON = "Coming in the new editor";

export interface FrameCommands {
  /** FR-1: the frame's new top-left corner, in canvas px. */
  move?: (id: string, x: number, y: number) => void;
  /** FR-1: the frame's new viewport, in CSS px (the width snapped to a breakpoint, or free). */
  resize?: (id: string, w: number, h: number) => void;
  /** FR-2: the canvas label only; the route never changes. */
  rename?: (id: string, name: string) => void;
  /** SR-3 (#1140): "Keep /customers": the screen's route becomes the page its frame landed on. */
  keepRoute?: (id: string, route: string) => void;
  /** FR-3: show this state in this frame. */
  switchState?: (id: string, state: string) => void;
  /** FR-3: ⌥-pick in the state menu: that state as its own frame, beside this one. */
  openState?: (id: string, state: string) => void;
  /** FR-3: "Add a state from a fixture": the recorder's fixtures (P0-1). */
  addFixtureState?: (id: string) => void;
  /** FR-7: "Spread states ⇧S" in the state menu. */
  spreadStates?: (id: string) => void;
  /** FR-7: "Collapse": fold the spread state, size and theme frames back into this frame. */
  collapseStates?: (id: string) => void;
  /** FR-7: "Spread sizes" in the size menu: this frame at each of these widths (every breakpoint), side by side. */
  spreadSizes?: (id: string, widths: readonly number[]) => void;
  /** FR-7: "Spread states × sizes" in the size menu: each state at each of these widths, one row per state. */
  spreadGrid?: (id: string, widths: readonly number[]) => void;
  /** FR-7: "Spread themes" in the theme menu: this frame in Light and in Dark, side by side. */
  spreadThemes?: (id: string) => void;
  /** FR-10: pin the app's current state as a frame. */
  pinState?: (id: string) => void;
  /**
   * FR-10: Re-record on a pinned frame that says "Couldn't reach this state". The next ⌘⇧S on that frame replaces the
   * pin's route and recipe (same pin, same name), instead of adding a pin.
   */
  rerecordState?: (id: string) => void;
  /** FR-10: the pin dialog's Pin (with the name) and Cancel. */
  pinConfirm?: (name: string) => void;
  pinCancel?: () => void;
  /** FR-5: ⌥-pick in the size menu: a sibling frame of the same screen at this viewport, beside this one. */
  addSized?: (id: string, w: number, h: number) => void;
  /** FR-6: the app's theme in this frame (never inspa's own, SY-4). */
  setTheme?: (id: string, theme: FrameTheme) => void;
  /**
   * FR-11 and FR-19: Make it real. On an explore draft, `to` is where it lands (E15: "into inspa/drafts/ or onto a
   * route"); a proposal has one place and leaves it out. `route` puts it onto the screen it was made beside when it
   * has one (SR-8: Replace <screen>), else on a new page; `new` is always a new screen at its own route.
   */
  makeReal?: (id: string, to?: "draft" | "route" | "new") => void;
  /**
   * #1932 (PF-Explore › P0-7): Make it real on a drawn top-level draft frame in a repo project: its page and route as one
   * session step, and a live screen where the frame is. Resolves to that step, or null when refused (the host says why).
   */
  makeDrawnReal?: (frame: { id: string; name: string; x: number; y: number; w: number; h: number }) => Promise<{ step: number } | null>;
  /** SR-6: the route a new screen (a draft frame) gets on Make it real, as the designer typed it in its header. */
  proposeRoute?: (id: string, route: string) => void;
  /** #838: pick this take of a screen draft (the frame's id is the take's). Never removes the others. */
  pickTake?: (id: string) => void;
  /** #236: a new blank draft frame, and what the explore project starts from. */
  blank?: BlankCommands;
  /** Decisions > Sample data: make synthetic fixtures with the app's API shapes and show this frame with them. */
  fillSampleData?: (id: string) => void;
  /** DA-6: the Missing data chip's Generate: the designer's agent makes fixtures for these calls (`POST /api/data/generate`). */
  generateData?: (id: string, keys: string[]) => Promise<DataResult>;
  /** DA-6: the chip's Paste JSON: write this body as the call's fixture (`POST /api/data/fixture`), then the frame loads again. */
  saveFixture?: (id: string, key: string, body: unknown, status?: number) => Promise<DataResult>;
  /** DA-7: Reset data: drop the frame's in-memory writes and load it again on the files as they are. */
  resetData?: (id: string) => void;
  /** DA-7: Save as state: write the frame's edited collections into a new state folder (`POST /api/data/save-state`). */
  saveDataState?: (id: string, name: string, files: { key: string; body: unknown }[]) => Promise<DataResult>;
  /** DA-7: Slow on adds 1.5 s to every request this frame makes (for this editor session). */
  setDataSlow?: (id: string, on: boolean) => void;
  /** FR-19: pick this explore draft over its peers; they stay as explore drafts, marked Rejected with the reason. */
  pickExplore?: (id: string) => void;
  /** DX-9: bring back an option that lost a pick: a candidate again, one History step ("Brought back B"), one undo. */
  bringBack?: (id: string) => void;
  /**
   * P0-12 (PF-Explore "Sketch to lo-fi draft", E16 OV-12): Make this on a drawing. One lo-fi explore draft built from the
   * project's components (the starter kit when it has none), beside `over` (the frame the drawing sits on, or null);
   * no agent run. `takes` 3 (×3, #1314) asks for three takes, kept as one explore set (A, B, C, each with Pick).
   * Resolves true when it was made; false when the host said why it couldn't (in a toast). With ×3 over a frame, `page`
   * carries every live frame's page srcs (`inspa:page-srcs`, by frame id), so the host can find the screen's own page
   * when route discovery names none (a links-only router, #1366) and seed the takes from it.
   */
  makeSketch?: (marks: readonly SketchDraftMark[], over: string | null, takes?: 1 | 3, page?: SketchPage) => Promise<boolean>;
  reload?: (id: string) => void;
  copyUrl?: (id: string) => void;
  /** #235: open these frames (the frame, or the whole selection it is in) in Chrome, one window each, in this order. Call it in the click's own task. */
  openInChrome?: (ids: readonly string[]) => void;
  compareWithMain?: (id: string) => void;
  duplicateAsDraft?: (id: string) => void;
  lockFromAgents?: (id: string) => void;
  remove?: (id: string) => void;
  /** DX-6: throw away the whole explore set this explore draft is in (facts `exploreSet`), with an Undo. */
  throwAwaySet?: (id: string) => void;
  /** FR-8: start a run on this frame's crash, with the error and its source attached. */
  fixError?: (id: string) => void;
  /** FR-8: open the user's code editor at the crash's file and line. */
  openFile?: (id: string) => void;
  /** FR-8: unshield this frame for one sign-in. */
  signIn?: (id: string) => void;
}
