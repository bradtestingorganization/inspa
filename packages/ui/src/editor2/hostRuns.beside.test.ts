// Several agents at once: messages of one chat go one after the other, other chats work beside it in copies of the app.
import { createSessionStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";
import type { EditRequest, EditStreamEvent, InspaApi } from "../api.js";
import type { HostChats } from "./hostChats.js";
import { createRunsController, type PromptDetail } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as NonNullable<EditRequest["selection"]>;
const settle = () => new Promise((r) => setTimeout(r, 5));

function setup() {
  const sent: Array<EditRequest & { land: (step: number) => void }> = [];
  const undone: unknown[] = [];
  let made = 0;
  const store = createStore(() => ({ original: false, list: [], openId: "a" as string | null, title: null, messages: [], error: null }));
  const chats = {
    store,
    forNext: async () => store.getState().openId ?? undefined,
    fresh: async () => `new${++made}`,
    sentNew: () => 0,
    joined: () => undefined,
    gone: () => undefined,
    poke: () => undefined,
  } as unknown as HostChats;
  const api = {
    getSession: async () => ({ steps: [] }),
    sessionAction: async (...a: unknown[]) => void undone.push(a),
    edit: (req: EditRequest, o?: { onEvent?: (e: EditStreamEvent) => void }) =>
      new Promise((ok) => {
        sent.push({
          ...req,
          land: (step) => {
            o?.onEvent?.({ type: "done", step, files: ["src/App.tsx"] } as unknown as EditStreamEvent);
            ok({});
          },
        });
      }),
  } as unknown as InspaApi;
  const held = { approve: async () => undefined, reject: async () => undefined };
  const c = createRunsController(api, createSessionStore(), undefined, held, undefined, undefined, undefined, chats);
  const say = async (prompt: string, more: Partial<PromptDetail> = {}) => {
    const id = c.send({ prompt, selection: SEL, ...more });
    await settle();
    return id;
  };
  const going = () => sent.map((s) => [s.prompt, s.chat, !!s.background]);
  return { c, sent, undone, say, going, open: (id: string | null) => store.setState({ openId: id }) };
}

describe("runs beside each other", () => {
  it("one chat goes in order; another chat starts at once in a copy", async () => {
    const { say, going, open, sent } = setup();
    await say("one");
    await say("two");
    expect(going()).toEqual([["one", "a", false]]);
    open("b");
    await say("three");
    expect(going()).toEqual([
      ["one", "a", false],
      ["three", "b", true],
    ]);
    sent[0]!.land(1);
    await settle();
    expect(going()[2]).toEqual(["two", "a", false]);
  });

  it("in the background: a chat of its own and a copy, even with nothing else going", async () => {
    const { say, going } = setup();
    await say("tidy the footer", { background: true });
    await say("now this");
    expect(going()).toEqual([
      ["tidy the footer", "new1", true],
      ["now this", "a", false],
    ]);
  });

  it("no more than three copies; the next starts when one is done", async () => {
    const { say, going, sent } = setup();
    for (const n of [1, 2, 3, 4]) await say(`job ${n}`, { background: true });
    expect(going()).toHaveLength(3);
    sent[1]!.land(1);
    await settle();
    expect(going()[3]).toEqual(["job 4", "new4", true]);
  });

  it("a prototype and three versions wait for the app's own files", async () => {
    const { say, going, open } = setup();
    await say("one");
    open("b");
    await say("try it", { prototype: true });
    await say("after it");
    expect(going()).toHaveLength(1);
  });

  it("undo takes back the run's own step, whichever landed first", async () => {
    const { c, say, sent, undone } = setup();
    const first = await say("one");
    await say("two", { background: true });
    sent[1]!.land(1);
    await settle();
    sent[0]!.land(2);
    await settle();
    c.commands.undo!(first);
    expect(undone).toEqual([["revert", { steps: [2] }]]);
  });
});
