/**
 * How `App()` is put together from feature hooks (`app/use*.ts`).
 *
 * A feature hook owns its state, effects and handlers. Next to whatever the shell renders, it
 * returns any of these slices, and `App()` lists the hook's result in its `features`:
 *
 * - `onMessage`: what it does with `inspa:*` messages from the overlay, by message type;
 * - `onAnyFrameMessage`: the same, for messages it takes from any canvas frame, active or not;
 * - `onFrameReady`: what it tells a canvas frame again after the frame (re)loaded;
 * - `shortcuts`: what its keyboard shortcuts do, by `ShortcutId`;
 * - `commands`: its fields of the command palette's context (`AppCommandContext`).
 *
 * One message type, shortcut or context field has exactly one owner. A second owner throws when
 * the slices are merged (every render, so any test that mounts `App` fails), and `mergeSlices` also
 * makes it a type error for slices passed directly with their literal keys (`satisfies`).
 */
import type { ShortcutId } from "../commands.js";
import type { InspaMessage } from "../protocol.js";

/** Which canvas frame an overlay message came from (Breakpoints mode has several, #263). */
export interface MessageFrom {
  /** The frame's window: the one that spoke, or the active frame's when the sender can't be placed. */
  source: Window | null | undefined;
  /** The frame's index among `wins`, or -1 when it can't be placed. */
  idx: number;
  /** Every canvas frame's window. */
  wins: Array<Window | null>;
  /** The message came from the frame the selection lives in (or can't be placed). */
  fromActive: boolean;
  /** The window that posted the message, as the event gave it (it may be none of the canvas frames). */
  sender: MessageEventSource | null;
}

export type MessageType = InspaMessage["type"];

/** Handlers for `inspa:*` messages, by type. Each gets the message narrowed to its type. */
export type MessageHandlers = { [K in MessageType]?: (msg: Extract<InspaMessage, { type: K }>, from: MessageFrom) => void };

/**
 * Called for a canvas frame that (re)loaded, once it has been greeted: a feature re-sends what the
 * frame's overlay forgot (its mode, a forced state, markers…). `App()` runs these in a fixed order.
 */
export type FrameReadyHandler = (from: MessageFrom) => void;

/** Shortcut handlers, by id. True when the shortcut did something (the key is then consumed). */
export type ShortcutHandlers = Partial<Record<ShortcutId, () => boolean>>;

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;

/** The keys more than one of the slices has. */
type Duplicates<S extends readonly object[], Seen = never> = S extends readonly [infer H, ...infer R extends readonly object[]]
  ? Extract<keyof H, Seen> | Duplicates<R, Seen | keyof H>
  : never;

type Disjoint<S extends readonly object[]> = [Duplicates<S>] extends [never] ? unknown : { "two slices have the key": Duplicates<S> };

/**
 * One object from several features' slices. A key two slices both have is a type error (for
 * slices that keep their literal keys) and always throws, naming `what` and the key.
 */
export function mergeSlices<S extends readonly object[]>(what: string, ...slices: S & Disjoint<S>): UnionToIntersection<S[number]> {
  const out: Record<string, unknown> = {};
  for (const slice of slices as readonly object[]) {
    for (const [key, value] of Object.entries(slice)) {
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new Error(`Two feature slices both have the ${what} "${key}"`);
      out[key] = value;
    }
  }
  return out as UnionToIntersection<S[number]>;
}

/** What a feature hook may hand to `App()`, next to what the shell renders. */
export interface FeatureSlices {
  onMessage?: MessageHandlers;
  onAnyFrameMessage?: MessageHandlers;
  onFrameReady?: FrameReadyHandler;
  shortcuts?: ShortcutHandlers;
  commands?: object;
}

type SliceKey = "onMessage" | "onAnyFrameMessage" | "shortcuts" | "commands";
type SliceOf<F, K extends SliceKey> = F extends { [P in K]: infer S } ? (S extends object ? S : object) : object;

/**
 * One kind of slice from every feature that has it, merged. The result keeps each slice's own
 * fields, so the palette context is checked for completeness where it is used. A key two features
 * both have throws, naming `what` and the key.
 */
export function collectSlices<F extends readonly FeatureSlices[], K extends SliceKey>(features: F, key: K, what: string): UnionToIntersection<SliceOf<F[number], K>> {
  const slices = features.map((f) => f[key]).filter((s): s is NonNullable<typeof s> => !!s);
  return (mergeSlices as (what: string, ...slices: object[]) => unknown)(what, ...slices) as UnionToIntersection<SliceOf<F[number], K>>;
}

/** What a canvas frame that (re)loaded is told again, in the features' order. */
export function frameReadyHandlers(features: readonly FeatureSlices[]): FrameReadyHandler[] {
  return features.flatMap((f) => (f.onFrameReady ? [f.onFrameReady] : []));
}

/** Run the handler for `msg`, if any feature has one. True when one did. */
export function dispatchMessage(handlers: MessageHandlers, msg: InspaMessage, from: MessageFrom): boolean {
  const handle = handlers[msg.type] as ((m: InspaMessage, f: MessageFrom) => void) | undefined;
  if (!handle) return false;
  handle(msg, from);
  return true;
}

/** Run the handler for a shortcut; false when no feature has one (or it did nothing). */
export function runShortcutHandler(handlers: ShortcutHandlers, id: ShortcutId): boolean {
  const handle = handlers[id];
  return handle ? handle() : false;
}
