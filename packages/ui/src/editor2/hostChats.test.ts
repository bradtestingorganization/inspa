// The first change on the original app makes a design and its chat: that chat stays open, also when the list of the
// new design was read before the chat was in it.
import { createSessionStore } from "@inspa/editor";
import { expect, it, vi } from "vitest";
import { createHostChats } from "./hostChats.js";

it("keeps the first change's chat open when the design's list doesn't have it yet", async () => {
  let session: string | null = null;
  const message = { id: "m1", prompt: "Add a page", startedAt: new Date(0).toISOString(), status: "done" };
  const fetchImpl = vi.fn(async (path: string) => {
    const body = path.startsWith("/api/chats/")
      ? { chat: { title: "Add a page", messages: [message] } }
      : path.startsWith("/api/chats")
        ? { session, chats: [], unreadable: [] }
        : { open: "original", original: {} };
    return new Response(JSON.stringify(body));
  });
  const chats = createHostChats(createSessionStore(), fetchImpl as unknown as typeof fetch);
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledWith("/api/designs", undefined));
  session = "new-design";
  chats.joined("c1", chats.sentNew());
  await vi.waitFor(() => expect(chats.store.getState().messages).toHaveLength(1));
  expect(chats.store.getState()).toMatchObject({ openId: "c1", title: "Add a page" });
});

it("keeps a new chat open that was opened while the first change was making the design", async () => {
  let session: string | null = null;
  const first = { id: "c1", title: "Add a page", messages: [] };
  const fetchImpl = vi.fn(async (path: string) => {
    const body = path.startsWith("/api/chats") ? { session, chats: session ? [first] : [], unreadable: [] } : { open: "original", original: {} };
    return new Response(JSON.stringify(body));
  });
  const chats = createHostChats(createSessionStore(), fetchImpl as unknown as typeof fetch);
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledWith("/api/designs", undefined));
  const from = chats.sentNew();
  chats.open(null);
  session = "new-design";
  chats.joined("c1", from);
  await vi.waitFor(() => expect(chats.store.getState().list).toHaveLength(1));
  expect(chats.store.getState().openId).toBeNull();
});

it("closes a chat of the user's folder once the original app is open, so the first message starts a design", async () => {
  let session: string | null = "s1";
  const fetchImpl = vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Response(JSON.stringify({ reason: "no-design" }), { status: 409 });
    const old = { id: "c1", title: "Add a footer", messages: [] };
    const body = path.startsWith("/api/chats/")
      ? { chat: old }
      : path.startsWith("/api/chats")
        ? { session, chats: session ? [old] : [], unreadable: [] }
        : { open: session ? null : "original", original: {} };
    return new Response(JSON.stringify(body));
  });
  const store = createSessionStore();
  const chats = createHostChats(store, fetchImpl as unknown as typeof fetch);
  await vi.waitFor(() => expect(chats.store.getState().title).toBe("Add a footer"));
  session = null;
  store.getState().mirror({ designs: { open: "original", designs: [], original: {} } as unknown as NonNullable<ReturnType<typeof store.getState>["designs"]> });
  await vi.waitFor(() => expect(chats.store.getState().openId).toBeNull());
  expect(await chats.forNext()).toBeUndefined();
});
