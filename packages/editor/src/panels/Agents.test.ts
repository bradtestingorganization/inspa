import { describe, expect, it } from "vitest";
import type { ChatSummary } from "../runs/chats.js";
import type { Run } from "../runs/store.js";
import { agentRows } from "./Agents.js";

const run = (id: string, more: Partial<Run>): Run => ({ id, prompt: id, by: "you", at: 0, state: "running", chat: "b", ...more });
const chat = (id: string, status: string) => ({ id, title: `Chat ${id}`, status }) as unknown as ChatSummary;
const said = (runs: Run[], list: ChatSummary[] = [], put: string[] = []) =>
  agentRows(runs, { openId: "a", list }, new Set(put)).map((r) => [r.title, r.line, r.standing]);

describe("the agents in other chats", () => {
  it("says what each is doing, and leaves the open chat's out", () => {
    expect(
      said([
        run("here", { chat: "a" }),
        run("footer", { activity: "Edited src/ui/Footer.tsx" }),
        run("ask", { state: "waiting", question: { id: "q", text: "Which?" } }),
        run("next", { state: "queued" }),
      ]),
    ).toEqual([
      ["footer", "Changing the footer", "working"],
      ["ask", "Needs you", "needs"],
      ["next", "Waiting for its turn", "waiting"],
    ]);
  });

  it("keeps a finished one until it is put away, and never a stopped one", () => {
    const runs = [run("done", { state: "landed" }), run("broke", { state: "failed" }), run("off", { state: "stopped" })];
    expect(said(runs)).toEqual([
      ["done", "Done", "done"],
      ["broke", "Didn't work", "failed"],
    ]);
    expect(said(runs, [], ["done", "broke"])).toEqual([]);
  });

  it("after a reload, lists the chats the server says are working", () => {
    expect(said([], [chat("a", "running"), chat("b", "running"), chat("c", "done")])).toEqual([["Chat b", "Working", "working"]]);
  });
});
