/**
 * `presence.*` on the event bus (#12): who is in this project's editor room, published once per change however many
 * editor tabs are open.
 *
 * Every tab opens its own `GET /api/presence` (presence-relay.ts), and each is its own member of Inspa Cloud's room,
 * so each relay stream hears the same `join` / `update` / `leave`. Publishing from each stream would send every event
 * once per tab. The daemon does not open a room subscription of its own for this: Cloud has no listen-only mode, so
 * the daemon would show up in the room as one more person. Instead this mirror keeps one view of the room per relay
 * stream (its hello's `you` and `members`, then its events) and publishes from one of them, the feeder: the oldest
 * stream that is still open. When the feeder closes, the next one takes over and the mirror publishes the difference
 * between what it said and what the new feeder sees, so nothing is said twice and nothing is missed.
 *
 * A closing stream's own member has left the room: the mirror says `presence.leave` for it at once, rather than
 * waiting for Cloud to tell the others. With no stream left the daemon no longer sees the room, so everyone it had
 * announced leaves (`closed`).
 *
 * Members Cloud sends that `@inspa/protocol`'s `PresenceMemberSchema` refuses are left out (Cloud is another
 * process; a bad member never fails the relay). A publish the bus refuses goes to `onError`.
 */
import { PresenceMemberSchema, type DaemonEvent } from "@inspa/protocol";
import type { EventBus } from "./event-bus.js";

type Member = Extract<DaemonEvent, { type: "presence.join" }>["member"];
type LeaveReason = "closed" | "timeout";

interface View {
  /** This stream's own member id. */
  self: string;
  members: Map<string, Member>;
}

export interface PresenceMirror {
  /** A relay stream got Cloud's hello: `you` is its own member, `members` everyone else already there. */
  hello(stream: string, you: unknown, members: unknown): void;
  /** A relay stream got one room event (`join`, `update`, `leave`; anything else is ignored). */
  event(stream: string, event: string, data: unknown): void;
  /** A relay stream ended (the tab closed, Cloud closed it, the connection dropped). */
  close(stream: string): void;
  /** The members published so far, for tests. */
  members(): Member[];
}

export interface PresenceMirrorOptions {
  events: EventBus;
  onError?: (e: unknown) => void;
}

function member(raw: unknown): Member | null {
  const parsed = PresenceMemberSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

const same = (a: Member, b: Member) => JSON.stringify(a) === JSON.stringify(b);

export function createPresenceMirror(opts: PresenceMirrorOptions): PresenceMirror {
  /** One view per open relay stream, in the order they said hello (a Map keeps insertion order). */
  const views = new Map<string, View>();
  /** What the bus has been told: the room as the daemon last announced it. */
  const published = new Map<string, Member>();

  const publish = (event: DaemonEvent) => {
    try {
      opts.events.publish(event);
    } catch (e) {
      opts.onError?.(e);
    }
  };
  const feeder = (): string | undefined => views.keys().next().value;

  function announce(m: Member): void {
    const was = published.get(m.id);
    if (was && same(was, m)) return;
    published.set(m.id, m);
    publish({ type: was ? "presence.update" : "presence.join", member: m });
  }

  function leave(id: string, reason: LeaveReason): void {
    if (!published.delete(id)) return;
    publish({ type: "presence.leave", id, reason });
  }

  /** Make what was published match the feeder's view (empty when no stream is open). */
  function sync(): void {
    const id = feeder();
    const target = id ? views.get(id)!.members : new Map<string, Member>();
    for (const was of [...published.keys()]) if (!target.has(was)) leave(was, "closed");
    for (const m of target.values()) announce(m);
  }

  return {
    hello(stream, you, others) {
      const self = member(you);
      if (!self) return;
      const members = new Map<string, Member>([[self.id, self]]);
      for (const raw of Array.isArray(others) ? others : []) {
        const m = member(raw);
        if (m) members.set(m.id, m);
      }
      views.set(stream, { self: self.id, members });
      if (feeder() === stream) sync();
    },
    event(stream, event, data) {
      const view = views.get(stream);
      if (!view) return;
      const d = (data ?? {}) as { member?: unknown; id?: unknown; reason?: unknown };
      if (event === "join" || event === "update") {
        const m = member(d.member);
        if (!m) return;
        view.members.set(m.id, m);
        if (feeder() === stream) announce(m);
      } else if (event === "leave") {
        if (typeof d.id !== "string") return;
        view.members.delete(d.id);
        if (feeder() === stream) leave(d.id, d.reason === "timeout" ? "timeout" : "closed");
      }
    },
    close(stream) {
      const view = views.get(stream);
      if (!view) return;
      views.delete(stream);
      // This stream's own member left the room: no other view should still show it.
      for (const v of views.values()) v.members.delete(view.self);
      leave(view.self, "closed");
      sync();
    },
    members: () => [...published.values()],
  };
}
