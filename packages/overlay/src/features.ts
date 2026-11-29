/**
 * How the overlay (./client.ts) is put together from features.
 *
 * A feature is one module that owns its state, its DOM in the overlay layer and
 * the UI → overlay messages it answers. `installOverlay()` installs each one with
 * the shared `OverlayContext` (./context.ts) and routes every incoming message
 * through one dispatch table built from the features' `onMessage` maps, so adding
 * a feature never means another closure variable or `else if` in client.ts.
 *
 * To add a feature: write `./features/<name>.ts` exporting an installer
 * (`(ctx: OverlayContext) => OverlayFeature`) and add one line to
 * `./features/index.ts`. Its message types go in `./protocol/<name>.ts`, in that
 * file's `<Name>ToUiMessage` / `<Name>ToOverlayMessage` unions.
 *
 * Two kinds of feature module:
 * - Self-contained (listed in `./features/index.ts`: draw, file-drop, inspect, links): only the
 *   hooks below. client.ts never names them.
 * - Wired in (the other `./features/*.ts`, and ./design-mode.ts, ./text-edit.ts,
 *   ./force-theme.ts, ./eyedropper.ts, ./presence.ts, ./stress.ts, ./check.ts): they also own their
 *   state and messages, but client.ts installs them at a fixed point and calls them at
 *   fixed places in `render()`, the pointer / key listeners and the MutationObserver
 *   callback, because that order is observable (the order of the layer's children, of
 *   posted messages and of timers). Keep a new feature self-contained unless it truly
 *   needs one of those places.
 */
import { type OverlayContext } from "./context.js";
import { type UiToOverlayMessage } from "./protocol.js";

/** The `type` of every message the UI can send to the overlay. */
export type UiMessageType = UiToOverlayMessage["type"];

/** Handles one UI → overlay message. `e` is the `message` event it came in (for `e.origin`). */
export type MessageHandler<K extends UiMessageType> = (data: Extract<UiToOverlayMessage, { type: K }>, e: MessageEvent) => void;

/** The messages a feature answers, by `type`. */
export type MessageHandlers = { [K in UiMessageType]?: MessageHandler<K> };

/** What installing a feature gives back to the overlay. Everything is optional. */
export interface OverlayFeature {
  /** The UI → overlay messages this feature answers. A type can have only one handler across all features. */
  onMessage?: MessageHandlers;
  /** Re-place this feature's boxes; runs on every overlay frame, after the built-in outlines. */
  render?(): void;
  /**
   * True while this feature draws over `el` in the selection's place (the agent comet, ./features/glint.ts): the
   * selection's blue box and chip leave that element until it lets go. Asked for each selected element every frame,
   * before the outlines are placed, so keep it cheap.
   */
  holds?(el: Element): boolean;
  /** The overlay is being destroyed: clear timers and observers. */
  dispose?(): void;
}

/** Installs a feature into an overlay. */
export type FeatureInstaller = (ctx: OverlayContext) => OverlayFeature;

/** Routes a message to the feature that handles its `type`; true when one did. */
export type Dispatch = (data: { type: string }, e: MessageEvent) => boolean;

/**
 * One table of message handlers from all the features. Two features naming the
 * same message type is a programming error: it throws here, when the overlay
 * installs, rather than letting one silently shadow the other.
 */
export function createDispatch(features: readonly Pick<OverlayFeature, "onMessage">[]): Dispatch {
  const table = new Map<string, (data: never, e: MessageEvent) => void>();
  for (const feature of features) {
    for (const [type, handler] of Object.entries(feature.onMessage ?? {})) {
      if (typeof handler !== "function") continue;
      if (table.has(type)) throw new Error(`Inspa overlay: two features handle "${type}"`);
      table.set(type, handler as (data: never, e: MessageEvent) => void);
    }
  }
  return (data, e) => {
    const handler = table.get(data.type);
    if (!handler) return false;
    handler(data as never, e);
    return true;
  };
}
