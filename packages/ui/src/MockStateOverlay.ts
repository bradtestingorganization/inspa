/**
 * The fake overlay for pinned states (#234, FR-10): answers the capture / restore messages of ./stateRecipe.ts the way
 * the real overlay does (packages/overlay/src/features/state-recipe.ts), in `@inspa/protocol`'s shapes. Restored from
 * git history after #885 deleted it with editor 1; #560's FR-10 wiring can use it in its tests.
 *
 * For unit and component tests (jsdom): attached to a frame's window, it takes the messages posted to it, answers on the
 * editor's window from that frame, and records what it was asked.
 */
import { PROTOCOL_VERSION } from "./protocol.js";
import { CAPTURE_STATE, RESTORE_STATE, STATE_CAPTURED, STATE_RESTORED, type RestoreFailure, type StateRecipe } from "./stateRecipe.js";

/** A recipe as the overlay records one: New invoice clicked on /invoices, over live data. */
export const MOCK_RECIPE: StateRecipe = {
  route: "/invoices",
  state: null,
  steps: [{ action: "click", target: { selector: "[data-testid=new-invoice]", src: "src/InvoicesPage.tsx:12:7", text: "New invoice" } }],
};

export interface MockStateOverlayOptions {
  /** What a capture answers: a recipe and title, or a failure. Default: `{ recipe: MOCK_RECIPE, title: "New invoice" }`. */
  capture?: { recipe: unknown; title?: string; url?: string } | { fail: string } | "silent";
  /** What a restore answers. Default `ok`. */
  restore?: "ok" | { fail: RestoreFailure; step?: number } | "silent";
}

export class MockStateOverlay {
  /** Every capture and restore asked of this frame, in order. */
  readonly asked: Array<{ type: string; id: string; recipe?: unknown }> = [];
  private readonly win: Window;
  private readonly original: Window["postMessage"];

  constructor(
    win: Window,
    private options: MockStateOverlayOptions = {},
  ) {
    this.win = win;
    this.original = win.postMessage.bind(win);
    win.postMessage = ((data: unknown, ...rest: unknown[]) => {
      if (!this.answer(data)) (this.original as (...a: unknown[]) => void)(data, ...rest);
    }) as Window["postMessage"];
  }

  /** Change the answers (e.g. make the next restore fail). */
  set(options: MockStateOverlayOptions) {
    this.options = { ...this.options, ...options };
  }

  /** The restores asked so far. */
  get restores() {
    return this.asked.filter((a) => a.type === RESTORE_STATE);
  }

  detach() {
    this.win.postMessage = this.original;
  }

  private reply(data: object) {
    // Asynchronously, as a real frame would: from the frame, on the editor's window.
    setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data: { version: PROTOCOL_VERSION, ...data }, source: this.win })), 0);
  }

  private answer(data: unknown): boolean {
    const m = data as { type?: unknown; id?: unknown; recipe?: unknown } | null;
    if (!m || typeof m !== "object" || typeof m.id !== "string") return false;
    if (m.type === CAPTURE_STATE) {
      this.asked.push({ type: CAPTURE_STATE, id: m.id });
      const c = this.options.capture ?? { recipe: MOCK_RECIPE, title: "New invoice" };
      if (c === "silent") return true;
      this.reply("fail" in c ? { type: STATE_CAPTURED, id: m.id, ok: false, reason: c.fail } : { type: STATE_CAPTURED, id: m.id, ok: true, ...c });
      return true;
    }
    if (m.type === RESTORE_STATE) {
      this.asked.push({ type: RESTORE_STATE, id: m.id, recipe: m.recipe });
      const r = this.options.restore ?? "ok";
      if (r === "silent") return true;
      this.reply(
        r === "ok"
          ? { type: STATE_RESTORED, id: m.id, ok: true }
          : { type: STATE_RESTORED, id: m.id, ok: false, reason: r.fail, ...(r.step !== undefined ? { step: r.step } : {}) },
      );
      return true;
    }
    return false;
  }
}
