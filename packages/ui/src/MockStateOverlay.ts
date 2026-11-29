/**
 * The fake overlay for pinned states (#234): answers the capture / restore messages of ./stateRecipe.ts
 * the way the real overlay will, so the editor side stands on its own until the engine lane ships them.
 * (The ticket's "MockOverlay"; that name is taken by ./MockOverlay.tsx, the reference-image overlay.)
 *
 * For unit and component tests (jsdom): attached to a frame's window, it takes the messages posted to it,
 * answers on the editor's window from that frame, and records what it was asked. The e2e twin, run inside
 * the real app frames, is `fakeStateOverlay` in e2e/canvas-pinned-states.spec.ts.
 */
import { PROTOCOL_VERSION } from "./protocol.js";
import { CAPTURE_STATE, RESTORE_STATE, STATE_CAPTURED, STATE_RESTORED, type StateRecipe } from "./stateRecipe.js";

export interface MockStateOverlayOptions {
  /** What a capture answers: a recipe and title, or a failure. Default: `{ recipe: { mock: 1 }, title: "New invoice" }`. */
  capture?: { recipe: StateRecipe; title?: string; url?: string } | { fail: string } | "silent";
  /** What a restore answers. Default `ok`. */
  restore?: "ok" | { fail: string } | "silent";
}

export class MockStateOverlay {
  /** Every capture and restore asked of this frame, in order. */
  readonly asked: Array<{ type: string; id: string; recipe?: StateRecipe }> = [];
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
      const c = this.options.capture ?? { recipe: { mock: 1 }, title: "New invoice" };
      if (c === "silent") return true;
      this.reply("fail" in c ? { type: STATE_CAPTURED, id: m.id, ok: false, reason: c.fail } : { type: STATE_CAPTURED, id: m.id, ok: true, ...c });
      return true;
    }
    if (m.type === RESTORE_STATE) {
      this.asked.push({ type: RESTORE_STATE, id: m.id, recipe: m.recipe });
      const r = this.options.restore ?? "ok";
      if (r === "silent") return true;
      this.reply(r === "ok" ? { type: STATE_RESTORED, id: m.id, ok: true } : { type: STATE_RESTORED, id: m.id, ok: false, reason: r.fail });
      return true;
    }
    return false;
  }
}
