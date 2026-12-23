// A message that stopped or didn't work before this window opened (a reload) can be run again, and takes its place.
import { createSessionStore, type ChatMessage, type ChatsData } from "@inspa/editor";
import { expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { EditRequest, InspaApi } from "../api.js";
import type { HostChats } from "./hostChats.js";
import { createRunsController } from "./hostRuns.js";

const message = (m: Partial<ChatMessage>): ChatMessage => ({
  id: "t1",
  prompt: "Louder heading\n\nScreen: Invoices (/invoices)",
  selection: { src: "src/a.tsx:1:1" },
  status: "error",
  error: "exited with code 1",
  progress: [],
  files: [],
  startedAt: "2026-01-01T10:00:00.000Z",
  kind: "app",
  steps: [],
  ...m,
});

function setup() {
  const store = createStore<ChatsData>(() => ({ original: false, list: [], openId: "c1", title: null, messages: [], error: null }));
  const chats = {
    store,
    open: () => undefined,
    search: () => undefined,
    forNext: async () => "c1",
    joined: () => undefined,
    poke: () => undefined,
  } as HostChats;
  const sent: EditRequest[] = [];
  const api = { getSession: async () => ({ steps: [] }), edit: async (r: EditRequest) => (sent.push(r), {}) } as unknown as InspaApi;
  const held = { approve: async () => undefined, reject: async () => undefined };
  const c = createRunsController(api, createSessionStore(), undefined, held, undefined, undefined, undefined, chats);
  return { c, sent, show: (messages: ChatMessage[]) => store.setState({ messages }) };
}

it("Try again sends the same words about the same page, in place of the one that failed", async () => {
  const { c, sent, show } = setup();
  show([message({ route: "/invoices", errorKind: "other" })]);
  const run = await vi.waitUntil(() => c.store.getState().runs[0]);
  expect(run).toMatchObject({ state: "failed", message: "t1", prompt: "Louder heading" });
  c.commands.retry!(run!.id);
  await vi.waitUntil(() => sent.length);
  expect(sent[0]).toMatchObject({
    prompt: "Louder heading\n\nScreen: Invoices (/invoices)",
    replaces: "t1",
    route: "/invoices",
    target: { kind: "open", focus: "/invoices" },
  });
  c.dispose();
});

it("only the chat's last message is offered again, and a stopped one resumes", async () => {
  const { c, show } = setup();
  show([message({}), message({ id: "t2", status: "stopped", reason: "interrupted" })]);
  await vi.waitUntil(() => c.store.getState().runs.length);
  expect(c.store.getState().runs.map((r) => [r.message, r.state])).toEqual([["t2", "stopped"]]);
  c.dispose();
});
