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

it("opens an earlier chat with one request, and says it is loading until then", async () => {
  localStorage.clear();
  const old = (id: string) => ({
    id,
    title: `Chat ${id}`,
    messages: [{ id: `m-${id}`, prompt: "Add a page", startedAt: new Date(0).toISOString(), status: "done" }],
  });
  const fetchImpl = vi.fn(async (path: string) => {
    const { pathname, searchParams } = new URL(path, "http://x");
    const open = searchParams.get("open");
    const body =
      pathname === "/api/chats"
        ? { session: "s1", chats: [old("c2"), old("c1")], unreadable: [], ...(open ? { chat: old(open === "c1" ? "c1" : "c2") } : {}) }
        : pathname.startsWith("/api/chats/")
          ? { chat: old(pathname.split("/").pop()!) }
          : { open: "d1", original: {} };
    return new Response(JSON.stringify(body));
  });
  const load = async () => {
    fetchImpl.mockClear();
    const chats = createHostChats(createSessionStore(), fetchImpl as unknown as typeof fetch);
    expect(chats.store.getState().loading).toBe(true);
    await vi.waitFor(() => expect(chats.store.getState()).toMatchObject({ loading: false, messages: [{}] }));
    return { chats, asked: fetchImpl.mock.calls.map(([p]) => p).filter((p) => p.startsWith("/api/chats")) };
  };
  const first = await load();
  expect(first.chats.store.getState()).toMatchObject({ openId: "c2", title: "Chat c2" });
  expect(first.asked).toEqual(["/api/chats?open=newest"]);
  // The older one is opened, and is the one a reload shows: also with one request.
  first.chats.open("c1");
  await vi.waitFor(() => expect(first.chats.store.getState().title).toBe("Chat c1"));
  const again = await load();
  expect(again.chats.store.getState()).toMatchObject({ openId: "c1", title: "Chat c1" });
  expect(again.asked).toEqual(["/api/chats?open=c1"]);
});
