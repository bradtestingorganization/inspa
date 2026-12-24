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

function setup(refuse?: (r: EditRequest) => string | undefined, list?: Promise<unknown[]>, more: object = {}) {
  const store = createStore<ChatsData>(() => ({ original: false, list: [], openId: "c1", title: null, messages: [], error: null }));
  const chats = {
    store,
    open: () => undefined,
    search: () => undefined,
    fresh: async () => undefined,
    forNext: async () => store.getState().openId ?? undefined,
    sentNew: () => 0,
    joined: () => undefined,
    gone: () => store.setState({ openId: null }),
    poke: () => undefined,
  } as HostChats;
  const sent: EditRequest[] = [];
  const edit = async (r: EditRequest) => {
    sent.push(r);
    const reason = refuse?.(r);
    if (reason) throw Object.assign(new Error("refused"), { reason });
    return {};
  };
  const api = { getSession: async () => ({ steps: [] }), edit, ...more } as unknown as InspaApi;
  const held = { approve: async () => undefined, reject: async () => undefined, list: async () => list ?? [] };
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

it("a message sent before the project was open, from a chat of the user's folder, goes to the design's own chat", async () => {
  const { c, sent } = setup((r) => (r.chat ? "other-design" : undefined));
  c.send({ prompt: "Bolder", target: { kind: "open" } });
  await vi.waitUntil(() => c.store.getState().runs[0]?.state === "landed");
  expect(sent.map((r) => r.chat)).toEqual(["c1", undefined]);
  c.dispose();
});

it("says so when the design refuses it again", async () => {
  const { c, sent } = setup(() => "other-design");
  c.send({ prompt: "Bolder", target: { kind: "open" } });
  await vi.waitUntil(() => c.store.getState().runs[0]?.state === "failed");
  expect(sent).toHaveLength(2);
  c.dispose();
});

it("a change that waits for a yes is one entry after a reload, also when the chat was read before the list of what waits", async () => {
  let answer: (held: unknown[]) => void = () => undefined;
  const { c, show } = setup(undefined, new Promise((r) => (answer = r)));
  show([message({ status: "done", approval: { kind: "approval", id: "h1", reasons: ["behaviour"] } as unknown as ChatMessage["approval"] })]);
  answer([{ id: "h1", reasons: ["behaviour"], prompt: "Louder heading", at: "2026-01-01T10:00:01.000Z" }]);
  await vi.waitUntil(() => c.store.getState().runs[0]?.message);
  expect(c.store.getState().runs.map((r) => [r.id, r.message, r.chat])).toEqual([["held-h1", "t1", "c1"]]);
  c.dispose();
});

it("Stop on a prototype cancels it once its message has the run's name, also when Stop came first", async () => {
  const cancels: Array<string | undefined> = [];
  let end!: (e: Error) => void;
  const api = {
    getSession: async () => ({ steps: [] }),
    newPrototype: () => new Promise((_, no) => (end = no)),
    cancelEdit: async (id?: string) => {
      cancels.push(id);
      end(Object.assign(new Error("Stopped"), { reason: "cancelled" }));
    },
  };
  const { c, show } = setup(undefined, undefined, api);
  const id = c.send({ prompt: "A bigger list", target: { kind: "open" }, prototype: true });
  await vi.waitUntil(() => end);
  const going = message({ prompt: "A bigger list", status: "running", startedAt: new Date().toISOString() });
  show([going]);
  await vi.waitUntil(() => c.store.getState().runs[0]?.message);
  c.commands.stop!([id]);
  expect(cancels).toEqual([]);
  show([{ ...going, runId: "j-1" }]);
  await vi.waitUntil(() => c.store.getState().runs[0]?.state === "stopped");
  expect(cancels).toEqual(["j-1"]);
  c.dispose();
});
