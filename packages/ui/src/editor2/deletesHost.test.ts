// Deleting a chat: what still runs in it is stopped by its own name first, and the request is one the server takes.
import { createRunsStore, type RunsHost } from "@inspa/editor";
import { afterEach, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import { deleteCommands } from "./deletesHost.js";

afterEach(() => vi.unstubAllGlobals());

it("stops the message that is going, waits for it to end, then deletes the chat and closes it", async () => {
  const sent: string[] = [];
  let left = 2;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    sent.push(`${method} ${path}`);
    if (method !== "GET") expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    if (method === "DELETE" && left-- > 0) return new Response(JSON.stringify({ error: "going", reason: "running" }), { status: 409 });
    return new Response(
      JSON.stringify({
        chat: {
          messages: [
            { status: "done", runId: "r1" },
            { status: "running", runId: "r2" },
          ],
        },
      }),
    );
  });
  const cancelEdit = vi.fn(async () => undefined);
  const open = vi.fn();
  const runs = { store: createRunsStore(), commands: {}, chats: { store: { getState: () => ({ openId: "c1" }) }, open } } as unknown as RunsHost;
  await deleteCommands({ cancelEdit } as unknown as InspaApi, runs).chat("c1", true);
  expect(cancelEdit.mock.calls).toEqual([["r2"]]);
  expect(sent.filter((s) => s.startsWith("DELETE"))).toHaveLength(3);
  expect(open).toHaveBeenCalledWith(null);
});
