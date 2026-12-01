/**
 * The frame commands (#486, master doc › E04 Frames): what a frame asks the host to do. The editor never writes the
 * canvas document itself; it calls these. `move`, `resize` and `rename` are this slice's (FR-1, FR-2); the optional
 * slots are filled by the other slice-2 frame tickets. A command the host leaves out shows its control with
 * `aria-disabled` and the "Coming in the new editor" tooltip, as slice 1 does.
 */
import type { BlankCommands } from "../drafts/blank.js";
import type { SketchDraftMark } from "../drafts/sketchDraft.js";
import type { FrameTheme } from "./facts.js";

/** The tooltip on a frame control whose command the host does not offer yet. */
export const COMING_SOON = "Coming in the new editor";

export interface FrameCommands {
  /** FR-1: the frame's new top-left corner, in canvas px. */
  move?: (id: string, x: number, y: number) => void;
  /** FR-1: the frame's new viewport, in CSS px (the width snapped to a breakpoint, or free). */
  resize?: (id: string, w: number, h: number) => void;
  /** FR-2: the canvas label only; the route never changes. */
  rename?: (id: string, name: string) => void;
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
  /** FR-7: "Spread themes" in the theme menu: this frame in Light and in Dark, side by side. */
  spreadThemes?: (id: string) => void;
  /** FR-10: pin the app's current state as a frame. */
  pinState?: (id: string) => void;
  /** FR-10: the pin dialog's Pin (with the name) and Cancel. */
  pinConfirm?: (name: string) => void;
  pinCancel?: () => void;
  /** FR-5: ⌥-pick in the size menu: a sibling frame of the same screen at this viewport, beside this one. */
  addSized?: (id: string, w: number, h: number) => void;
  /** FR-6: the app's theme in this frame (never inspa's own, SY-4). */
  setTheme?: (id: string, theme: FrameTheme) => void;
  /**
   * FR-11 and FR-19: Make it real. On an explore draft, `to` is where it lands (E15: "into inspa/drafts/ or onto a
   * route"); a proposal has one place and leaves it out.
   */
  makeReal?: (id: string, to?: "draft" | "route") => void;
  /** #838: pick this take of a screen draft (the frame's id is the take's). Never removes the others. */
  pickTake?: (id: string) => void;
  /** #236: a blank draft frame takes Library components, arranges them freely, and makes code from them. */
  blank?: BlankCommands;
  /** Decisions > Sample data: make synthetic fixtures with the app's API shapes and show this frame with them. */
  fillSampleData?: (id: string) => void;
  /** FR-19: pick this explore draft over its peers; they stay as explore drafts, marked Rejected with the reason. */
  pickExplore?: (id: string) => void;
  /**
   * P0-12 (PF-Explore, "Sketch to lo-fi draft"): Make this on a frame's sketch marks. One lo-fi explore draft built from
   * the project's components (the starter kit when it has none), beside the frame; no agent run. Resolves true when it
   * was made (the marks can leave the canvas), false when the host said why it couldn't.
   */
  makeSketch?: (id: string, marks: readonly SketchDraftMark[]) => Promise<boolean>;
  /** FR-18: draw this frame at Lo-fi, Mid or Real. A view only: the code never changes. */
  setFidelity?: (id: string, level: "lo-fi" | "mid" | "real") => void;
  /** FR-18: draw every frame without a level of its own at this level (the whole-canvas dial). A view only. */
  setCanvasFidelity?: (level: "lo-fi" | "mid" | "real") => void;
  reload?: (id: string) => void;
  copyUrl?: (id: string) => void;
  /** #235: open these frames (the frame, or the whole selection it is in) in Chrome, one window each, in this order. Call it in the click's own task. */
  openInChrome?: (ids: readonly string[]) => void;
  compareWithMain?: (id: string) => void;
  duplicateAsDraft?: (id: string) => void;
  lockFromAgents?: (id: string) => void;
  remove?: (id: string) => void;
  /** FR-8: start a run on this frame's crash, with the error and its source attached. */
  fixError?: (id: string) => void;
  /** FR-8: open the user's code editor at the crash's file and line. */
  openFile?: (id: string) => void;
  /** FR-8: unshield this frame for one sign-in. */
  signIn?: (id: string) => void;
}
