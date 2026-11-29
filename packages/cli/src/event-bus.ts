/**
 * The daemon's event bus (#12, docs/architecture.md › Processes: "the daemon (Hono routes, event bus, …)"): every
 * event the daemon tells the editor about goes through {@link EventBus.publish}, which checks it against
 * `@inspa/protocol`'s `DaemonEventSchema`, numbers it (`seq` 1, 2, 3, … for this process, named by `boot`) and hands
 * it to every subscriber (the event socket, event-socket.ts). The last `capacity` events are kept so a client that
 * reconnects gets what it missed ({@link EventBus.replay}).
 *
 * Presence is state, not history (docs/architecture.md › Where state lives: "Presence … Never stored"). Every cursor
 * move is one `presence.update`, so kept as history they would push `run.*` and `step.*` out of the replay ring within
 * seconds. Only the newest `presence.update` of each member is kept: a newer one, or that member's `presence.leave`,
 * takes the older one out. Joins and leaves are always kept. Every subscriber still gets every frame live; only the
 * replay is coalesced, and folding it (upsert on join or update, delete on leave) ends in the same room. A frame taken
 * out because a newer one supersedes it never makes a replay a `gap`: only frames pushed out by `capacity` do.
 *
 * An event the schema refuses is a daemon bug: `publish` throws, so tests catch it where it is made.
 */
import { randomBytes } from "node:crypto";
import { DaemonEventSchema, EVENT_REPLAY_CAPACITY, type DaemonEvent, type EventFrame, type EventReplay } from "@inspa/protocol";

export interface EventReplayResult {
  replay: EventReplay;
  /** The events after `after`, oldest first (`complete` only). */
  frames: EventFrame[];
}

export interface EventBus {
  /** This process's id; `seq` numbers mean something only together with it. */
  readonly boot: string;
  /** Check, number, keep and send one event. Returns its frame. */
  publish(event: DaemonEvent): EventFrame;
  /** The newest event's `seq`, 0 before the first. */
  latest(): number;
  /**
   * What a client that saw everything up to `after` of `boot` missed: `none` with no resume point, `reset` for
   * another boot (or an `after` this process never reached), `gap` when some of them are no longer kept, else
   * `complete` with the frames (presence coalesced to the newest `presence.update` of each member, see above).
   */
  replay(resume?: { boot: string; after: number }): EventReplayResult;
  /** Every frame published from now on, in order. Returns the unsubscribe. */
  subscribe(listener: (frame: EventFrame) => void): () => void;
}

export interface EventBusOptions {
  /** How many events to keep for replay (default `EVENT_REPLAY_CAPACITY`). */
  capacity?: number;
  /** The process id (default random). */
  boot?: string;
  /** The clock (tests). */
  now?: () => Date;
  /** A subscriber that throws is reported here; the others still get the frame. */
  onListenerError?: (e: unknown) => void;
}

export function createEventBus(opts: EventBusOptions = {}): EventBus {
  const capacity = Math.max(1, Math.floor(opts.capacity ?? EVENT_REPLAY_CAPACITY));
  const boot = opts.boot ?? randomBytes(9).toString("base64url");
  const now = opts.now ?? (() => new Date());
  const kept: EventFrame[] = [];
  const listeners = new Set<(frame: EventFrame) => void>();
  /** The kept `presence.update` of each member, by member id. */
  const presence = new Map<string, EventFrame>();
  /** The newest `seq` pushed out by `capacity`: a client that saw less than this missed something. */
  let evictedThrough = 0;
  let seq = 0;

  const drop = (frame: EventFrame | undefined) => {
    if (!frame) return;
    const at = kept.indexOf(frame);
    if (at >= 0) kept.splice(at, 1);
  };

  return {
    boot,
    publish(event) {
      const parsed = DaemonEventSchema.parse(event);
      const frame: EventFrame = { kind: "event", seq: ++seq, at: now().toISOString(), event: parsed };
      if (parsed.type === "presence.update") {
        drop(presence.get(parsed.member.id));
        presence.set(parsed.member.id, frame);
      } else if (parsed.type === "presence.leave") {
        drop(presence.get(parsed.id));
        presence.delete(parsed.id);
      }
      kept.push(frame);
      if (kept.length > capacity) {
        const out = kept.shift()!;
        evictedThrough = out.seq;
        if (out.event.type === "presence.update" && presence.get(out.event.member.id) === out) presence.delete(out.event.member.id);
      }
      for (const listener of [...listeners]) {
        try {
          listener(frame);
        } catch (e) {
          opts.onListenerError?.(e);
        }
      }
      return frame;
    },
    latest: () => seq,
    replay(resume) {
      if (!resume) return { replay: "none", frames: [] };
      if (resume.boot !== boot || resume.after > seq) return { replay: "reset", frames: [] };
      if (resume.after < evictedThrough) return { replay: "gap", frames: [] };
      return { replay: "complete", frames: kept.filter((f) => f.seq > resume.after) };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
