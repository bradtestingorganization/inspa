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
        : { open: "original" };
    return new Response(JSON.stringify(body));
  });
  const chats = createHostChats(createSessionStore(), fetchImpl as unknown as typeof fetch);
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledWith("/api/designs", undefined));
  session = "new-design";
  chats.joined("c1");
  await vi.waitFor(() => expect(chats.store.getState().messages).toHaveLength(1));
  expect(chats.store.getState()).toMatchObject({ openId: "c1", title: "Add a page" });
});
