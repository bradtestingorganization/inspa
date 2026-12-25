/**
 * The open design's chats, from `/api/chats` (contract: `@inspa/protocol` commands/chats.ts), for Chat. The open one is
 * remembered per design in this browser. While a message is going it is read again every second, so its steps show and
 * a reload, or another window, follows it too.
 */
import type { ChatMessage, ChatsData, ChatsHost, ChatSummary, SessionStore } from "@inspa/editor";
import { startsDesign } from "@inspa/editor";
import type { DesignsList } from "@inspa/protocol";
import { createStore } from "zustand/vanilla";

/** Changes that come together are read once. */
const SETTLE_MS = 200;
const FOLLOW_MS = 1000;
/** Inspa didn't answer: asked again after this. */
const LOST_MS = 3000;

export interface HostChats extends ChatsHost {
  /** The chat the next message goes to, made now when it is a new one. Undefined: the design's first change makes it. */
  forNext(): Promise<string | undefined>;
  /** A new chat for one message, without opening it. Undefined: the design's first change makes it. */
  fresh(): Promise<string | undefined>;
  /** A message goes from the new chat that is open and has no id yet. Which one: New chat pressed again is another. */
  sentNew(): number;
  /** A message was taken into chat `id`: the new chat that sent it (`from`, of `sentNew`) is that one now. */
  joined(id: string, from: number): void;
  /** Chat `id` is not the open design's: a new one takes its place. */
  gone(id: string): void;
  /** Read again: something happened. */
  poke(): void;
}

type OpenChat = { id: string; title: string; messages: ChatMessage[] };

const NEW = "new";
/** The chat that was open last, in any design. */
const LAST = "inspa.chat.last";
const keyOf = (design: string | null) => `inspa.chat.${design ?? "none"}`;

function remembered(design: string | null, list: readonly ChatSummary[]): string | null {
  let id: string | null = null;
  try {
    id = localStorage.getItem(keyOf(design));
  } catch {
    // Blocked storage: the newest chat opens.
  }
  if (id === NEW) return null;
  return list.some((c) => c.id === id) ? id : (list[0]?.id ?? null);
}

function remember(design: string | null, id: string | null): void {
  try {
    localStorage.setItem(keyOf(design), id ?? NEW);
    if (id) localStorage.setItem(LAST, id);
  } catch {
    // Blocked storage: this window still knows.
  }
}

/** Asked for before the design is known: the chat that was open last, else the design's newest. */
function likely(): string {
  try {
    return localStorage.getItem(LAST) ?? "newest";
  } catch {
    return "newest";
  }
}

export function createHostChats(session: SessionStore, fetchImpl: typeof fetch = (...a) => fetch(...a)): HostChats {
  const store = createStore<ChatsData>(() => ({ original: false, list: [], openId: null, title: null, messages: [], error: null, loading: true }));
  const read = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetchImpl(path, init);
    const body = (await res.json().catch(() => ({}))) as T & { error?: string; reason?: string };
    if (!res.ok) throw Object.assign(new Error(body.error || `${res.status}`), { reason: body.reason });
    return body;
  };
  /** The design whose chats are listed; undefined before the first read. */
  let design: string | null | undefined;
  /** The chat this window's last message made, which the list may not have yet. */
  let made: string | undefined;
  let query = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let again = false;

  const readOriginal = () =>
    read<DesignsList>("/api/designs").then(
      (d) => store.setState({ original: startsDesign(d) }),
      () => undefined,
    );

  const refresh = async () => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    let lost = false;
    try {
      const asked = query.trim();
      // The open chat comes with the list. Asked for after it, it waits behind everything else the editor loads at its
      // start: a browser sends six requests at a time.
      const want = store.getState().openId ?? (design === undefined ? likely() : undefined);
      const params = new URLSearchParams({ ...(asked ? { q: asked } : {}), ...(want ? { open: want } : {}) });
      const r = await read<{ session: string | null; chats: ChatSummary[]; unreadable: unknown[]; chat?: OpenChat }>(
        `/api/chats${params.size ? `?${params}` : ""}`,
      );
      const n = r.unreadable.length;
      store.setState({ list: r.chats, error: n ? `${n === 1 ? "A chat" : `${n} chats`} couldn't be read. Nothing was deleted.` : null });
      if (r.session !== design) {
        design = r.session;
        void readOriginal();
        // A chat just made is open before this list has it. Any other open one is another design's.
        const { openId } = store.getState();
        if (openId && openId === made) remember(design, openId);
        // New chat was pressed while the first message was making this design: it stays open.
        else if (!openId && sentFrom !== undefined && sentFrom !== pressed) remember(design, null);
        else show(remembered(design, r.chats));
      }
      const id = store.getState().openId;
      if (id) {
        const chat =
          r.chat?.id === id
            ? r.chat
            : (
                await read<{ chat: OpenChat }>(`/api/chats/${id}`).catch((e: unknown) => {
                  // Deleted elsewhere: a new chat takes its place.
                  if ((e as { reason?: string }).reason === "no-chat") show(null);
                  throw e;
                })
              ).chat;
        const now = store.getState();
        if (now.openId === id && (now.title !== chat.title || JSON.stringify(now.messages) !== JSON.stringify(chat.messages)))
          store.setState({ title: chat.title, messages: chat.messages });
      }
    } catch (e) {
      if ((e as { reason?: string }).reason !== "no-chat") {
        store.setState({ error: "Couldn't read your chats. Check that Inspa is still open." });
        again = false;
        lost = true;
      }
    } finally {
      reading = false;
      if (store.getState().loading) store.setState({ loading: false });
      const s = store.getState();
      if (again) {
        again = false;
        poke();
      } else if (lost) poke(LOST_MS);
      else if (s.messages.some((m) => m.status === "running") || s.list.some((c) => c.status === "running")) poke(FOLLOW_MS);
    }
  };
  const poke = (ms = SETTLE_MS) => {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), ms);
  };
  const show = (id: string | null) => {
    if (id === store.getState().openId) return;
    store.setState({ openId: id, title: null, messages: [] });
  };
  /** The new chat that is open, by how often New chat was pressed, and the one the last message went from. */
  let pressed = 0;
  let sentFrom: number | undefined;
  const open = (id: string | null) => {
    if (id === null) pressed++;
    show(id);
    remember(design ?? null, id);
    void refresh();
  };

  let making: Promise<string | undefined> | undefined;
  const fresh = async (): Promise<string | undefined> => {
    try {
      const { chat } = await read<{ chat: ChatSummary }>("/api/chats", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      poke();
      return chat.id;
    } catch (e) {
      if ((e as { reason?: string }).reason === "no-design") return undefined;
      throw e;
    }
  };
  const next = async (): Promise<string | undefined> => {
    const { openId } = store.getState();
    if (openId) return openId;
    const id = await fresh();
    if (!id) return undefined;
    made = id;
    // Another chat may have been opened meanwhile: it stays open.
    if (store.getState().openId === null) open(id);
    return id;
  };

  session.subscribe((s, prev) => {
    if (s.steps !== prev.steps || s.cur !== prev.cur || s.session !== prev.session || s.designs?.open !== prev.designs?.open) poke();
  });
  void refresh();

  return {
    store,
    open,
    search: (q) => {
      if (q === query) return;
      query = q;
      poke();
    },
    sentNew: () => (sentFrom = pressed),
    joined: (id, from) => {
      made = id;
      if (store.getState().openId === null && from === pressed) open(id);
      else poke();
    },
    gone: (id) => {
      if (store.getState().openId === id) show(null);
    },
    fresh,
    // Messages sent together from a new chat share the one chat.
    forNext: () => (making ??= next().finally(() => (making = undefined))),
    poke: () => poke(),
  };
}
