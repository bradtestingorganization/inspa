import { describe, expect, it } from "vitest";
import { agoText, chatItems, chatLine, saidText, spoken, type ChatMessage, type ChatSummary } from "./chats.js";
import type { Run } from "./store.js";

const message = (id: string, prompt: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  prompt,
  selection: { src: "src/App.tsx:1:1" },
  status: "done",
  progress: [],
  files: [],
  startedAt: "2026-01-01T10:00:00.000Z",
  kind: "app",
  steps: [],
  ...extra,
});
const run = (id: string, extra: Partial<Run> = {}): Run => ({ id, prompt: id, state: "running", by: "you", at: 1, ...extra });

describe("a message as you wrote it", () => {
  it("leaves out what the agent reads after it", () => {
    expect(saidText({ prompt: "Make it louder\n\nScreen: Invoices (/invoices)\nContext: file a.ts" })).toBe("Make it louder");
    expect(saidText({ prompt: "Like this\n\nDrawn on the canvas, selected:\nBox" })).toBe("Like this");
    expect(saidText({ prompt: "New screen: A kanban board" })).toBe("A kanban board");
  });
  it("shows a hand edit the agent makes as what was edited, never the instructions", () => {
    const prompt = "Button, all uses · Weight · 500 → 700\n\nEdited by hand. Restyle every <Button> in src/ui/button.tsx";
    expect(saidText({ prompt })).toBe("Button, all uses: weight 500 to 700");
    const here = "Link · Fill · None → destructive\n\nOnly change this place. Leave alone: Link\n\nEdited by hand. Restyle the <Link>";
    expect(saidText({ prompt: here })).toBe("Link: fill None to destructive");
    expect(saidText({ prompt: "Make it bold\n\nOnly change this place. Leave alone: Button" })).toBe("Make it bold");
  });
  it("keeps your own paragraphs", () => {
    expect(saidText({ prompt: "First\n\nThen this" })).toBe("First\n\nThen this");
  });
});

describe("the open chat", () => {
  it("lays each run over its message and puts what has no message yet last", () => {
    const items = chatItems(
      [message("t1", "a"), message("t2", "b", { replacedBy: "t3" })],
      [run("r1", { message: "t1", chat: "c" }), run("r2", { chat: "c", at: Date.now() }), run("r3", { chat: "other" }), run("r4", { at: Date.now() })],
      "c",
    );
    expect(items.map((i) => [i.message?.id, i.run?.id])).toEqual([
      ["t1", "r1"],
      [undefined, "r2"],
      [undefined, "r4"],
    ]);
  });
  it("keeps a failure where it happened, and what waits its turn last", () => {
    const at = Date.parse("2026-01-01T10:00:00.000Z");
    const failed = run("failed", { state: "failed", chat: "c", at: at - 5 });
    const queued = run("queued", { state: "queued", chat: "c", at: at - 9 });
    expect(chatItems([message("t1", "a")], [queued, failed], "c").map((i) => i.key)).toEqual(["failed", "t1", "queued"]);
  });
  it("a new chat starts empty: a step held before this window opened is another chat's", () => {
    const held = run("held-1");
    expect(chatItems([], [held], null, 1)).toEqual([]);
    expect(chatItems([], [held], "c", 1)).toEqual([]);
    expect(chatItems([], [held], null, 0)).toHaveLength(1);
    expect(chatItems([], [run("sent-now")], null, 1)).toHaveLength(1);
  });
});

describe("a row of the list", () => {
  const chat = (extra: Partial<ChatSummary>): ChatSummary => ({ id: "c", title: "t", createdAt: "", activeAt: "", messages: 1, pages: [], ...extra });
  it("says what came of it", () => {
    expect(chatLine(chat({ pages: [{ route: "/invoices", name: "Invoices" }] }))).toBe("Changed Invoices");
    expect(chatLine(chat({ kept: { letter: "b" }, pages: [{ route: "/" }] }))).toBe("Kept version 2");
    expect(chatLine(chat({ status: "waiting", pages: [{ route: "/" }] }))).toBe("Needs you");
    expect(chatLine(chat({ pages: [{ route: "/__inspa/proto/a-form" }] }))).toBe("Made a prototype");
    expect(chatLine(chat({ messages: 0 }))).toBe("No messages yet");
  });
  it("says when", () => {
    const now = new Date(2026, 0, 10, 12, 0).getTime();
    const ago = (ms: number) => agoText(new Date(now - ms).toISOString(), now);
    expect([ago(12 * 60_000), ago(3_700_000), ago(20 * 3_600_000), ago(5 * 86_400_000)]).toEqual(["12 min", "1 hour", "Yesterday", "5 Jan"]);
  });
});

it("the reply leaves out the check's figures, wherever they stand", () => {
  expect(spoken("Made it.\n\nCheck: 2 values off-token · on-system 97%. Landed marked: needs a look.\n\nIt also changed Card.")).toBe(
    "Made it.\n\nIt also changed Card.",
  );
  expect(spoken("Check: Checked · on-system 100%.")).toBe("");
  expect(
    spoken(
      "Added it.\n\nNeeded a wider search: the change took a second try.\n\nThe check could not send it back (the element moved); the first result lands.",
    ),
  ).toBe("Added it.");
  expect(
    spoken("Added it.\n\nThe retry of a.tsx after the check failed, and not all of it could be put back (a.tsx); undo this step to restore it."),
  ).toContain("undo this step");
});
