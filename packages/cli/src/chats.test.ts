import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@inspa/core";
import { ChatSchema, listChatsCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readChats, writeChatImage } from "./chats.js";
import { changedPages } from "./edit-api.js";
import { Thread } from "./thread.js";

let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "inspa-chats-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const dir = (session = "s1") => join(root, ".inspa", "sessions", session, "chats");
const at = { src: "src/Table.tsx:3:5", component: "Table" };
const png = (data: string) => ({ mediaType: "image/png" as const, data, name: "mock.png" });
/** A design whose steps were made at `ats`. */
const design = (ats: string[], cur = ats.length) => ({ id: "s1", cur, checkpoints: [{ at: "start" }, ...ats.map((x) => ({ at: x }))] }) as unknown as Session;

it("names the pages a change is on as the canvas does, not by the text of a link to them", () => {
  mkdirSync(join(root, "src"));
  writeFileSync(
    join(root, "src/App.tsx"),
    `import { BrowserRouter, Route, Routes, Link } from "react-router-dom";
export const App = () => <BrowserRouter><Link to="/">email settings</Link><Routes><Route path="/" element={<p />} /><Route path="/invoices" element={<p />} /></Routes></BrowserRouter>;`,
  );
  expect(changedPages(root, ["src/Button.tsx"], "/?tab=1#x")).toEqual([{ route: "/", name: "Home" }]);
  expect(changedPages(root, ["src/Button.tsx"], "/gone")).toEqual([{ route: "/gone" }]);
  expect(changedPages(root, [], "/")).toEqual([]);
});

describe("chats of a design", () => {
  it("are all there after a restart, with steps, question, reply, files, pages and images", () => {
    const before = new Thread(root);
    const chat = before.createChat("s1");
    const m = before.start({
      prompt: "Put overdue invoices first\nand say how late",
      selection: at,
      session: "s1",
      chat: chat.id,
      route: "/invoices",
      marks: [{ n: 1, kind: "note", text: "here" }],
      images: [png("AAAA")],
    });
    before.run(m.id, "run-1");
    before.step(m.id, { type: "status", message: "Claude: working on Table" });
    before.step(m.id, { type: "tool", tool: "Read", message: "Read src/InvoicesPage.tsx" });
    before.step(m.id, { type: "tool", tool: "Edit", message: "Edit src/Table.tsx" });
    before.step(m.id, { type: "file-changed", message: "Editing src/Table.tsx", file: "src/Table.tsx" });
    before.asked("run-1", { questionId: "q1", text: "Go ahead?", quickAnswers: ["Yes", "No"] });
    before.answered("run-1", "q1", "Yes");
    before.finish(m.id, { type: "done", summary: "Late ones come first.", files: ["src/Table.tsx"] }, [{ route: "/invoices", name: "Invoices" }]);
    before.start({ prompt: "Shorter heading", selection: at, session: "s1", chat: before.createChat("s1").id });

    const after = new Thread(root);
    const got = after.publicChat(chat.id, undefined);
    expect(ChatSchema.safeParse(got).error).toBeUndefined();
    expect(got).toMatchObject({ title: "Put overdue invoices first", session: "s1", pages: [{ route: "/invoices", name: "Invoices" }], status: "done" });
    expect(got.messages).toHaveLength(1);
    expect(got.messages[0]).toMatchObject({
      kind: "app",
      route: "/invoices",
      marks: [{ n: 1, kind: "note", text: "here" }],
      steps: [{ activity: "Read src/InvoicesPage.tsx" }, { activity: "Edited src/Table.tsx", file: "src/Table.tsx" }],
      questions: [{ text: "Go ahead?", quickAnswers: ["Yes", "No"], answer: "Yes" }],
      summary: "Late ones come first.",
      files: ["src/Table.tsx"],
      images: [{ name: "mock.png", ref: "t1/0", url: "/api/session/thread/image?entry=t1&i=0" }],
    });
    expect(after.image("t1/0")).toEqual(png("AAAA"));
    // A new message never takes a saved one's id.
    expect(after.start({ prompt: "next", selection: at, session: "s1", chat: chat.id }).id).toBe("t3");
  });

  it("a run that was going when Inspa stopped reads as stopped", () => {
    const m = new Thread(root).start({ prompt: "slow", selection: at, session: "s1" });
    const after = new Thread(root);
    expect(after.get(m.id)).toMatchObject({ status: "stopped", reason: "interrupted" });
    expect(after.chatsOf("s1", undefined).chats[0]).toMatchObject({ status: "stopped" });
  });

  it("stay apart: each design lists its own, each chat gives the agent only its own earlier messages", async () => {
    const t = new Thread(root);
    const [a, b] = [t.createChat("s1", "A"), t.createChat("s1", "B")];
    const other = t.createChat("s2", "C");
    const say = (chat: string, prompt: string, runId: string) => {
      const m = t.start({ prompt, selection: at, session: "s1", chat });
      t.run(m.id, runId);
      t.finish(m.id, { type: "done", summary: `did ${prompt}`, files: ["src/Table.tsx"] });
      return m;
    };
    const first = say(a.id, "one", "r1");
    t.setStep(first.id, "x");
    say(b.id, "two", "r2");
    const undone = say(a.id, "three", "r3");
    t.setStep(undone.id, "y");

    expect(
      t
        .chatsOf("s1", undefined)
        .chats.map((c) => c.title)
        .sort(),
    ).toEqual(["A", "B"]);
    expect(t.chatsOf("s2", undefined).chats.map((c) => c.id)).toEqual([other.id]);
    expect(() => t.assertIn(other.id, "s1")).toThrow(/another design/);
    /** What the agent is told with a next message in the chat. */
    const told = async (chat: string, s?: Session, fresh = false) => {
      const { history, followsRun } = await t.context(t.start({ prompt: "next", selection: at, session: "s1", chat, fresh }).id, s);
      return [history.map((h) => h.prompt), followsRun];
    };
    expect(await told(a.id)).toEqual([["three", "one"], "r3"]);
    expect(await told(b.id)).toEqual([["two"], "r2"]);
    // An undone change is not what the next message builds on.
    expect(await told(a.id, design(["x", "y"], 1))).toEqual([["one"], undefined]);
    // Start fresh forgets what came before it, for the messages after it too.
    expect(await told(a.id, undefined, true)).toEqual([[], undefined]);
    say(a.id, "four", "r4");
    expect(await told(a.id)).toEqual([["four"], "r4"]);
  });

  it("are found by title, message, reply, file and answer", () => {
    const t = new Thread(root);
    const a = t.createChat("s1", "Calmer main button");
    t.finish(t.start({ prompt: "less loud", selection: at, session: "s1", chat: a.id }).id, {
      type: "done",
      summary: "Softer blue.",
      files: ["src/Button.tsx"],
    });
    t.createChat("s1", "Shorter heading");
    const found = (q: string) => t.chatsOf("s1", undefined, q).chats.map((c) => c.title);
    for (const q of ["MAIN button", "less loud", "softer", "src/button"]) expect(found(q), q).toEqual(["Calmer main button"]);
    expect(found("heading")).toEqual(["Shorter heading"]);
    expect(found("nothing like it")).toEqual([]);
    expect(found(" ")).toHaveLength(2);
  });

  it("a held change counts once approved; the kept option is the chat's", () => {
    const t = new Thread(root);
    const m = t.start({ prompt: "try two", selection: at, session: "s1" });
    t.offer(m.id, [
      { letter: "a", name: "Warning", files: ["a.tsx"] },
      { letter: "b", name: "Big number", files: ["b.tsx"] },
    ]);
    t.finish(m.id, {
      type: "done",
      files: [],
      summary: "Two takes.\n\nHeld for your approval before it lands: it changes how the app behaves. Approve to keep it, or reject to drop it.",
    });
    const approval = { id: "held-1", ref: "refs/inspa/runs/held-1", reasons: ["behaviour" as const], maxFiles: 5 };
    t.keep(m.id, "b", { files: ["b.tsx"], pages: [{ route: "/" }], approval });
    const list = () => new Thread(root).chatsOf("s1", undefined).chats[0]!;
    expect(list()).toMatchObject({ status: "waiting", pages: [] });
    expect(list().kept).toBeUndefined();
    t.decided("held-1", "approved", "x");
    expect(list()).toMatchObject({ status: "done", pages: [{ route: "/" }], kept: { letter: "b", name: "Big number" } });
    expect(t.get(m.id)!.summary).toBe("Two takes.");
  });

  it("a damaged file is reported and kept, and the other chats still work", () => {
    const t = new Thread(root);
    const good = t.createChat("s1", "Good");
    const bad = t.createChat("s1", "Bad");
    const file = join(dir(), `${bad.id}.json`);
    const half = readFileSync(file, "utf8").slice(0, 40);
    writeFileSync(file, half);

    const after = new Thread(root);
    const listed = after.chatsOf("s1", undefined);
    expect(listed.chats.map((c) => c.id)).toEqual([good.id]);
    expect(listed.unreadable).toEqual([{ id: bad.id, error: expect.stringContaining(`${bad.id}.json`) }]);
    expect(listChatsCommand.response.safeParse({ session: "s1", ...listed }).success).toBe(true);
    for (const use of [() => after.renameChat(bad.id, "x"), () => after.publicChat(bad.id, undefined), () => after.assertIn(bad.id, "s1")])
      expect(use).toThrow(/damaged/);
    after.start({ prompt: "goes on", selection: at, session: "s1" });
    expect(readFileSync(file, "utf8")).toBe(half);
    // A file that is JSON but no chat, or another chat's, is not taken for one either.
    writeFileSync(file, readFileSync(join(dir(), `${good.id}.json`)));
    expect(readChats(root).unreadable.map((c) => c.id)).toEqual([bad.id]);
    after.deleteChat(bad.id);
    expect(existsSync(file)).toBe(false);
  });

  it("a chat that can't be written does not fail the message", () => {
    mkdirSync(join(root, ".inspa", "sessions", "s1"), { recursive: true });
    writeFileSync(dir(), "a file where the folder goes");
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t = new Thread(root);
    expect(t.start({ prompt: "x", selection: at, session: "s1" }).id).toBe("t1");
    expect(said).toHaveBeenCalled();
    said.mockRestore();
  });

  it("images: kept in the chat's folder, the oldest dropped past the limit, deleted with the chat", () => {
    const t = new Thread(root, 10);
    const chat = t.createChat("s1");
    const send = (data: string) => t.start({ prompt: "like this", selection: at, session: "s1", chat: chat.id, images: [png(data)] });
    const first = send("AAAAAAAA");
    expect(readdirSync(join(dir(), chat.id))).toEqual(["t1-0.png"]);
    const second = send("BBBBBBBB");
    expect(readdirSync(join(dir(), chat.id))).toEqual(["t2-0.png"]);
    expect(t.image("t1/0")).toBeUndefined();
    expect(t.image("t2/0")?.data).toBe("BBBBBBBB");
    expect(() => t.deleteChat(chat.id)).toThrow(/still going/);
    for (const m of [first, second]) t.finish(m.id, { type: "error", message: "Stopped", reason: "cancelled" });
    t.deleteChat(chat.id);
    expect(readdirSync(dir())).toEqual([]);
  });

  it("no id leads out of the chats' folder", () => {
    writeFileSync(join(root, "secret.json"), "{}");
    const t = new Thread(root);
    t.createChat("s1");
    for (const id of ["../../../../secret", "..", "", "c123", "C:/x"]) expect(() => t.deleteChat(id), id).toThrow(/no such chat/);
    for (const ref of ["../t1/0", "t1/../../x", "t1/0/../../x"]) expect(t.image(ref), ref).toBeUndefined();
    const chat = { id: "c0123456789ab", createdAt: "", activeAt: "", entries: [] };
    expect(() => writeChatImage(root, { ...chat, session: "../../.." }, "t1/0", png("AAAA"))).toThrow();
    expect(() => writeChatImage(root, { ...chat, session: "s1" }, "../x", png("AAAA"))).toThrow();
    expect(() => writeChatImage(root, { ...chat, id: "../x", session: "s1" }, "t1/0", png("AAAA"))).toThrow();
    expect(existsSync(join(root, "secret.json"))).toBe(true);
  });
});

it("a chat is named, and found, by your words and never by an instruction of Inspa's, also one saved before", () => {
  const written = 'Fix this error from "Louder": exit 1';
  const t = new Thread(root);
  const chat = t.createChat("s1");
  const m = t.start({ prompt: `Calmer table\n\nNotes from Inspa:\nKeep it short`, selection: at, session: "s1", chat: chat.id });
  t.finish(m.id, { type: "error", message: "Not logged in", reason: "agent-failed", agentErrorKind: "auth" });
  const old = t.start({ prompt: written, selection: at, session: "s1", chat: t.createChat("s1").id });
  t.finish(old.id, { type: "done", files: [] });
  const file = join(dir(), `${old.chat}.json`);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), title: written }));
  const after = new Thread(root);
  expect(after.publicChat(chat.id, undefined)).toMatchObject({ title: "Calmer table", messages: [{ errorKind: "auth" }] });
  expect(after.publicChat(old.chat, undefined).title).toBe("Fix what went wrong");
  expect(after.chatsOf("s1", undefined, "keep it short").chats).toEqual([]);
});

it("opens the chat asked for, or the design's newest when it is not in that design", () => {
  const t = new Thread(undefined);
  const old = t.createChat("s1");
  const newest = t.createChat("s1");
  newest.activeAt = "2999-01-01T00:00:00.000Z";
  const other = t.createChat("s2");
  expect(t.openIn("s1", old.id)).toBe(old.id);
  expect(t.openIn("s1", other.id)).toBe(newest.id);
  expect(t.openIn("s1", "newest")).toBe(newest.id);
  expect(t.openIn("s3", old.id)).toBeUndefined();
});
