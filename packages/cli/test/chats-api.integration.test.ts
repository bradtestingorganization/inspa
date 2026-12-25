/**
 * The chats of a design over HTTP, on the real server with real runEdit jobs, sessions and the FakeAgent, on a temp git
 * copy of examples/ledgerly: two chats, a restart, and everything read back.
 */
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeAgent, firstJsxLine, type EditTask, type RunOptions } from "@inspa/core";
import { createChatCommand, getChatCommand, listChatsCommand, type RunEvent } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { createEventBus } from "../src/event-bus.js";
import { createSessionState, NDJSON, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Keeps what each run was told of earlier messages. */
class Recording extends FakeAgent {
  readonly told: Array<{ history: string[]; followsRun?: string; chat?: string }> = [];
  override run(task: EditTask, opts: RunOptions) {
    this.told.push({ history: (task.history ?? []).map((h) => h.prompt), followsRun: task.followsRun, chat: task.chat });
    return super.run(task, opts);
  }
}

let dir: string;
let server: InspaServer | undefined;
let line: number;
let agent: Recording;
let seen: RunEvent[];
const ledgerly = useLedgerlyRepo("inspa-chats-api-");

/** Start Inspa on the project, as a new process would: nothing is carried over but what is on disk. */
async function serve(a = new Recording()) {
  await server?.close();
  agent = a;
  seen = [];
  const events = createEventBus();
  events.subscribe((f) => void (f.event.type.startsWith("run.") && seen.push(f.event as RunEvent)));
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent, session, events },
    api: async (req, res) => session.handle(req, res),
  });
}

beforeEach(async () => {
  dir = ledgerly();
  line = firstJsxLine(readFileSync(join(dir, FILE), "utf8"));
  await serve();
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown, accept?: string) {
  const res = await fetch(new URL(path, server!.url), {
    method,
    headers: { "content-type": "application/json", origin: new URL(server!.url).origin, ...(accept ? { accept } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (accept ? await res.text() : await res.json()) as T };
}
const sel = () => ({ src: `${FILE}:${line}:5`, component: "InvoiceTable" });
const say = (prompt: string, extra: Record<string, unknown> = {}) =>
  call<{ ok: boolean; chat: string; thread: string; files: string[]; error?: string; reason?: string }>("POST", "/api/edit", {
    selection: sel(),
    prompt,
    route: "/invoices",
    ...extra,
  });
const list = async (query = "") => {
  const { body } = await call("GET", `/api/chats${query}`);
  return listChatsCommand.response.parse(body);
};
const chat = async (id: string): Promise<z.infer<typeof getChatCommand.response>["chat"]> => {
  const { status, body } = await call("GET", `/api/chats/${id}`);
  expect(status).toBe(200);
  return getChatCommand.response.parse(body).chat;
};

describe("chats over HTTP", () => {
  it("two messages in one chat and one in another are all there after a restart, and the chat goes on", async () => {
    // Before the first change there is no design to put a chat in.
    expect(await call("POST", "/api/chats", {})).toMatchObject({ status: 409, body: { reason: "no-design" } });
    const one = await say(`- padding: 1px fake:try:Read:${FILE}`, { images: [{ mediaType: "image/png", data: PNG }] });
    expect(one).toMatchObject({ status: 200, body: { ok: true, files: [FILE] } });
    const a = one.body.chat;
    const made = createChatCommand.response.parse((await call("POST", "/api/chats", { title: "Second" })).body);
    const b = made.chat.id;
    await say("- padding: 2px", { chat: b });
    const third = (await say("- padding: 3px", { chat: a })).body;

    // Each chat gave the agent only its own messages, and every event names the chat.
    expect(agent.told.map((t) => [t.history, t.chat])).toEqual([
      [[], undefined],
      [[], b],
      [[`- padding: 1px fake:try:Read:${FILE}`], a],
    ]);
    expect(agent.told[2]!.followsRun).toBe(seen.find((e) => e.type === "run.created")!.runId);
    expect([...new Set(seen.map((e) => e.chatId))]).toEqual([a, b]);

    await serve();
    const { session, chats, unreadable } = await list();
    expect(unreadable).toEqual([]);
    expect(chats.map((c) => [c.id, c.title, c.messages, c.status])).toEqual([
      [a, `- padding: 1px fake:try:Read:${FILE}`, 2, "done"],
      [b, "Second", 1, "done"],
    ]);
    expect(chats[0]!.pages).toEqual([{ route: "/invoices", name: "Invoices" }]);
    const saved = await chat(a);
    expect(saved.session).toBe(session);
    // The list brings the chat that opens along: the one asked for, or the newest.
    expect((await list(`?open=${b}`)).chat).toEqual(await chat(b));
    expect((await list("?open=newest")).chat).toEqual(saved);
    expect((await list()).chat).toBeUndefined();
    expect(saved.messages.map((m) => m.files)).toEqual([[FILE], [FILE]]);
    expect(saved.messages.map((m) => m.step)).toEqual([1, 3]);
    expect(saved.messages[0]!.steps.map((s) => s.activity)).toEqual([`Read ${FILE}`, `Edited ${FILE}`]);
    expect(saved.messages[0]!.summary).toBeTruthy();
    expect(saved.messages[1]!.id).toBe(third.thread);
    const image = await fetch(new URL(saved.messages[0]!.images![0]!.url!, server!.url));
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe(PNG);

    // It goes on where it was: the agent of the new process is told both earlier messages.
    const streamed = await call<string>("POST", "/api/edit", { selection: sel(), prompt: "- padding: 4px", chat: a }, NDJSON);
    expect(JSON.parse(streamed.body.split("\n")[0]!)).toEqual({ type: "thread", id: "t4", chat: a });
    expect(agent.told[0]!.history).toEqual(["- padding: 3px", `- padding: 1px fake:try:Read:${FILE}`]);

    // Search, rename, delete.
    expect((await list("?q=2px")).chats.map((c) => c.id)).toEqual([b]);
    expect((await call("POST", `/api/chats/${b}/rename`, { title: " Tighter rows " })).body).toMatchObject({ ok: true, chat: { title: "Tighter rows" } });
    expect((await call("DELETE", `/api/chats/${a}`)).status).toBe(200);
    expect((await list()).chats.map((c) => c.title)).toEqual(["Tighter rows"]);
    expect(readdirSync(join(dir, ".inspa", "sessions", session!, "chats"))).toEqual([`${b}.json`]);
  });

  it("a question and its answer are kept; a run cut off by a stop reads as stopped", async () => {
    const waiting = say("- padding: 1px\nask: Everywhere?");
    const question = () => seen.find((e) => e.type === "run.question");
    await expect.poll(question, { timeout: 20_000 }).toBeTruthy();
    const q = question()!;
    if (q.type !== "run.question") throw new Error("not a question");
    expect((await list()).chats[0]).toMatchObject({ id: q.chatId, status: "waiting" });
    // What another process would find if Inspa were killed here.
    const { Thread } = await import("../src/thread.js");
    expect(new Thread(dir).publicChat(q.chatId!, undefined).messages[0]).toMatchObject({ status: "stopped", reason: "interrupted" });

    await call("POST", "/api/runs/answer", { runId: q.runId, questionId: q.questionId, answer: "Yes" });
    expect((await waiting).status).toBe(200);
    expect((await chat(q.chatId!)).messages[0]).toMatchObject({
      status: "done",
      questions: [{ text: "Everywhere?", quickAnswers: ["Yes", "No"], answer: "Yes" }],
    });
  });

  it("refuses ids that are no chat, a chat of another design, and bad bodies", async () => {
    const a = (await say("- padding: 1px")).body.chat;
    for (const id of ["..%2f..%2f..%2fpackage", "..", "c0123456789ab", `${a}/../../x`]) {
      for (const method of ["GET", "DELETE"]) expect((await call(method, `/api/chats/${id}`)).status, `${method} ${id}`).toBeGreaterThanOrEqual(400);
    }
    expect((await call("GET", "/api/chats?session=../..")).status).toBe(400);
    expect(await say("x", { chat: "../../x" })).toMatchObject({ status: 400 });
    expect(await say("x", { chat: "c0123456789ab" })).toMatchObject({ status: 404, body: { reason: "no-chat" } });
    expect((await call("POST", `/api/chats/${a}/rename`, { title: " " })).status).toBe(400);

    const first = (await list()).session;
    expect((await call("POST", "/api/session/new", { name: "Other" })).status).toBe(200);
    expect((await list()).chats).toEqual([]);
    expect((await list(`?session=${first}`)).chats.map((c) => c.id)).toEqual([a]);
    expect(await say("- padding: 2px", { chat: a })).toMatchObject({ status: 409, body: { reason: "other-design" } });
    expect((await chat(a)).messages).toHaveLength(1);
  });
});
