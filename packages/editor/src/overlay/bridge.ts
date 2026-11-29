/**
 * The editor's side of the overlay protocol for one frame (master doc › E06 Overlay; @inspa/protocol › overlay): it
 * posts to the frame's window at the frame's origin, and takes a message only when it comes from that window and that
 * origin and parses as an overlay message. A request carries a fresh `requestId` and resolves with the answer that
 * carries it back (or null after `timeout` ms, or once the bridge is closed).
 */
import {
  HOT_UPDATE_MESSAGE,
  HotUpdateMessageSchema,
  OverlayToUiMessageSchema,
  PROTOCOL_VERSION,
  type HotUpdateMessage,
  type OverlayToUiMessage,
  type UiToOverlayMessage,
} from "@inspa/protocol";

/** What the bridge needs of the editor's window: where messages arrive. */
export interface BridgeHost {
  addEventListener(type: "message", fn: (e: MessageEvent) => void): void;
  removeEventListener(type: "message", fn: (e: MessageEvent) => void): void;
}

/** What it needs of the frame's window. */
export interface BridgeTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

export type FrameMessage = OverlayToUiMessage | HotUpdateMessage;

export interface Bridge {
  /** Posts `msg` to the frame. False when the frame has no window yet, or finding it throws. */
  post(msg: UiToOverlayMessage): boolean;
  /** Posts `msg` with a new `requestId` and resolves with the frame's answer of type `reply`, or null. */
  request<T extends FrameMessage["type"]>(
    msg: Omit<Extract<UiToOverlayMessage, { requestId: string }>, "requestId" | "version">,
    reply: T,
    timeout?: number,
  ): Promise<Extract<FrameMessage, { type: T }> | null>;
  /** Every valid message from the frame. */
  onMessage(fn: (msg: FrameMessage) => void): () => void;
  close(): void;
}

let seq = 0;

export function createBridge(host: BridgeHost, target: () => BridgeTarget | null | undefined, origin: string): Bridge {
  const listeners = new Set<(msg: FrameMessage) => void>();
  const pending = new Map<string, { type: string; done: (m: FrameMessage | null) => void; timer: ReturnType<typeof setTimeout> }>();

  /** The frame's window, or null when it has none yet or finding it throws (a frame being torn down, a test DOM). */
  const frameWindow = (): BridgeTarget | null => {
    try {
      return target() ?? null;
    } catch {
      return null;
    }
  };

  const onMessage = (e: MessageEvent) => {
    const win = frameWindow();
    if (!win || e.source !== (win as unknown) || e.origin !== origin) return;
    const data = e.data as { type?: unknown } | null;
    if (!data || typeof data.type !== "string" || !data.type.startsWith("inspa:")) return;
    const parsed = data.type === HOT_UPDATE_MESSAGE ? HotUpdateMessageSchema.safeParse(data) : OverlayToUiMessageSchema.safeParse(data);
    if (!parsed.success) return;
    const msg = parsed.data as FrameMessage;
    const id = (msg as { requestId?: unknown }).requestId;
    if (typeof id === "string") {
      const p = pending.get(id);
      if (p && p.type === msg.type) {
        pending.delete(id);
        clearTimeout(p.timer);
        p.done(msg);
      }
    }
    for (const fn of listeners) fn(msg);
  };
  host.addEventListener("message", onMessage);

  const post = (msg: UiToOverlayMessage): boolean => {
    const win = frameWindow();
    if (!win) return false;
    try {
      win.postMessage(msg, origin);
      return true;
    } catch {
      return false;
    }
  };

  return {
    post,
    request(msg, reply, timeout = 2000) {
      const requestId = `ed-${++seq}`;
      return new Promise((resolve) => {
        const done = (m: FrameMessage | null) => resolve(m as never);
        if (!post({ ...msg, version: PROTOCOL_VERSION, requestId } as UiToOverlayMessage)) return resolve(null);
        pending.set(requestId, { type: reply, done, timer: setTimeout(() => (pending.delete(requestId), done(null)), timeout) });
      });
    },
    onMessage(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      host.removeEventListener("message", onMessage);
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.done(null);
      }
      pending.clear();
      listeners.clear();
    },
  };
}

/** The origin a frame's `src` loads from, against the editor's own URL; null when it can't be told. */
export function frameOrigin(src: string, base: string): string | null {
  try {
    return new URL(src, base).origin;
  } catch {
    return null;
  }
}
