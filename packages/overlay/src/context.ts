/**
 * What every overlay feature (./features.ts) shares with `installOverlay()` (./client.ts):
 * the window and document, the overlay's layer, `post()` to the parent, the selection
 * and mode (owned by client.ts, read-only here), and the few actions features call back
 * into. State that only one feature uses lives in that feature's module, not here.
 */
import { type OverlayMode, type OverlayToUiMessage } from "./protocol.js";

export interface OverlayContext {
  readonly win: Window;
  readonly doc: Document;
  /** The overlay's fixed, `pointer-events: none` layer; features draw into it. */
  readonly layer: HTMLDivElement;
  /** Post to the parent. `targetOrigin` is set for messages that must only reach one origin. */
  post(message: OverlayToUiMessage, targetOrigin?: string): void;
  /** Re-place every box on the next frame (or now, where there is no requestAnimationFrame). */
  schedule(): void;

  /** The overlay's mode (`inspa:mode`). */
  readonly mode: OverlayMode;
  /** Origin that said `inspa:hello` (page content goes only there), or null before that. */
  readonly parentOrigin: string | null;
  /** The primary selection. */
  readonly selected: Element | null;
  /** Multi-select (#257): the other selected elements, oldest first. */
  readonly extras: Element[];
  /** The stamped element under the pointer while select mode is on. */
  readonly hovered: Element | null;
  /** True while Alt (Option) is held. */
  readonly altHeld: boolean;
  /** Last pointer position (viewport px), or null before the pointer has moved over the page. */
  readonly pointer: { x: number; y: number } | null;
  /** Present mode (#331): every Inspa tool is off and the layer is out of the page. */
  readonly presenting: boolean;
  /** True while elements on the page still wait for their source (the runtime lookup is loading a source map). */
  readonly stampsPending: boolean;

  select(el: Element | null): void;
  /** Multi-select (#257): add `el` to the selection, or remove it if selected. */
  toggle(el: Element): void;
  /** One multi-selection of `els` (at most `MAX_SELECTION`). */
  selectAll(els: readonly Element[], scroll?: boolean): void;
  setHovered(el: Element | null): void;
  /** Post `inspa:computed-style` (and `inspa:a11y` for the primary) for `el`. */
  postComputed(el: Element): void;
  /** Take keyboard focus into the app's window, so Esc reaches the overlay. */
  focusSelf(): void;

  /** An outline box / a label in the overlay's style (not yet in the layer). */
  makeBox(style: "dashed" | "solid"): HTMLDivElement;
  makeLabel(): HTMLDivElement;
  /** Put `box` and `label` around `el`, or hide both when `el` is null or gone. */
  place(box: HTMLDivElement, label: HTMLDivElement, el: Element | null): void;
  /** `performance.mark(name)` where the User Timing API exists (speed budgets, #742). */
  perfMark(name: string): void;
}
