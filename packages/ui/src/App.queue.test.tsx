/** Queued edits (#733): prompt another element while an edit runs; each runs as its own step after. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type EditOptions, type EditRequest, type InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const FILE = "src/billing/InvoiceTable.tsx";

function select(line: number) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: APP,
        data: {
          type: "inspa:select",
          version: PROTOCOL_VERSION,
          src: `${FILE}:${line}:7`,
          source: { file: FILE, line, column: 7 },
          component: "InvoiceTable",
          tag: "th",
          props: {},
          rect: { x: 0, y: 0, width: 10, height: 10 },
          label: `<InvoiceTable> ${FILE}:${line}`,
          text: "Header",
        },
      }),
    );
  });
}

/** Every edit waits until the test finishes it (`finish()`) or Stop cancels it. */
function heldServer() {
  const waiting: Array<{ req: EditRequest; done: () => void; cancel: () => void }> = [];
  let n = 0;
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (req: EditRequest, opts: EditOptions = {}) => {
      const id = `t${++n}`;
      opts.onEvent?.({ type: "thread", id });
      const outcome = await new Promise<"done" | "cancelled">((ok) => waiting.push({ req, done: () => ok("done"), cancel: () => ok("cancelled") }));
      if (outcome === "cancelled") throw new ApiError("Cancelled from the Inspa UI", 500, "cancelled", []);
      return { ok: true, message: `did ${req.prompt}`, files: [FILE], thread: id };
    }),
    cancelEdit: vi.fn(async () => {
      waiting.shift()?.cancel();
    }),
    undo: vi.fn(async () => ({ files: [FILE] })),
  } satisfies InspaApi;
  const finish = async () => {
    await act(async () => waiting.shift()?.done());
    await act(async () => {});
  };
  return { api, finish, running: () => waiting.length };
}

async function setup() {
  const server = heldServer();
  render(<App api={server.api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return server;
}

const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;
const submitBtn = () => screen.getByRole("button", { name: /^(apply|queue|editing…)$/i }) as HTMLButtonElement;
async function send(text: string) {
  fireEvent.change(input(), { target: { value: text } });
  await act(async () => {
    fireEvent.click(submitBtn());
  });
  await act(async () => {});
}
const queued = () => screen.queryAllByTestId("queued-entry").map((e) => within(e).getByTestId("queued-prompt").textContent);
const prompts = () => (screen.getAllByTestId("thread-entry") ?? []).map((e) => [within(e).getByTestId("thread-prompt").textContent, e.dataset.status]);

describe("queued edits (#733)", () => {
  it("keeps the composer usable while an edit runs; Queue holds the prompt with its element and runs it next", async () => {
    const server = await setup();
    select(14);
    await send("customer header pops");
    expect(server.api.edit).toHaveBeenCalledTimes(1);
    // The composer is empty and usable again; the button says Editing… until something is typed.
    expect(input().disabled).toBe(false);
    expect(input().value).toBe("");
    expect(submitBtn().textContent).toBe("Editing…");

    select(15);
    fireEvent.change(input(), { target: { value: "amount header pops" } });
    expect(submitBtn().textContent).toBe("Queue");
    expect(submitBtn().disabled).toBe(false);
    await send("amount header pops");
    expect(server.api.edit).toHaveBeenCalledTimes(1);
    expect(queued()).toEqual(["amount header pops"]);
    expect(input().value).toBe("");
    const row = screen.getByTestId("queued-entry");
    expect(row.textContent).toContain(`${FILE}:15`);
    expect(within(row).getByTestId("queued-status").textContent).toContain(`Runs after the earlier edit to ${FILE} lands`);

    // The first lands; the queued one starts with its own element, as its own edit.
    await server.finish();
    expect(server.api.edit).toHaveBeenCalledTimes(2);
    const req = server.api.edit.mock.calls[1]![0] as EditRequest;
    expect(req.prompt).toBe("amount header pops");
    expect(req.selection.src).toBe(`${FILE}:15:7`);
    expect(queued()).toEqual([]);
    await server.finish();
    expect(prompts()).toEqual([
      ["customer header pops", "done"],
      ["amount header pops", "done"],
    ]);
  });

  it("runs the queue in order, with remove and reorder", async () => {
    const server = await setup();
    select(14);
    await send("first");
    await send("second");
    await send("third");
    await send("fourth");
    expect(queued()).toEqual(["second", "third", "fourth"]);
    const rows = () => screen.getAllByTestId("queued-entry");
    fireEvent.click(within(rows()[2]!).getByTestId("queued-up"));
    expect(queued()).toEqual(["second", "fourth", "third"]);
    expect(within(rows()[0]!).getByTestId("queued-up")).toHaveProperty("disabled", true);
    expect(within(rows()[2]!).getByTestId("queued-down")).toHaveProperty("disabled", true);
    fireEvent.click(within(rows()[0]!).getByTestId("queued-down"));
    expect(queued()).toEqual(["fourth", "second", "third"]);
    fireEvent.click(within(rows()[1]!).getByTestId("queued-remove"));
    expect(queued()).toEqual(["fourth", "third"]);

    await server.finish();
    await server.finish();
    await server.finish();
    expect(server.api.edit.mock.calls.map((c) => (c[0] as EditRequest).prompt)).toEqual(["first", "fourth", "third"]);
    expect(server.running()).toBe(0);
  });

  it("Stop with a queue asks: keep runs the queue next, drop clears it, Keep running does nothing", async () => {
    const server = await setup();
    select(14);
    await send("one");
    await send("two");
    await send("three");
    const stop = () => within(screen.getAllByTestId("thread-entry").at(-1)!).getByTestId("thread-stop");

    await act(async () => fireEvent.click(stop()));
    expect(screen.getByTestId("thread-stop-ask").textContent).toContain("2 prompts are queued");
    expect(server.api.cancelEdit).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByTestId("stop-back")));
    expect(screen.queryByTestId("thread-stop-ask")).toBeNull();
    expect(server.api.cancelEdit).not.toHaveBeenCalled();

    // Keep: "one" stops, "two" starts.
    await act(async () => fireEvent.click(stop()));
    await act(async () => fireEvent.click(screen.getByTestId("stop-keep-queue")));
    await act(async () => {});
    expect(server.api.cancelEdit).toHaveBeenCalledTimes(1);
    expect(server.api.edit).toHaveBeenCalledTimes(2);
    expect(queued()).toEqual(["three"]);

    // Drop: "two" stops, "three" never runs.
    await act(async () => fireEvent.click(stop()));
    await act(async () => fireEvent.click(screen.getByTestId("stop-drop-queue")));
    await act(async () => {});
    expect(server.api.cancelEdit).toHaveBeenCalledTimes(2);
    expect(server.api.edit).toHaveBeenCalledTimes(2);
    expect(queued()).toEqual([]);
    expect(prompts()).toEqual([
      ["one", "stopped"],
      ["two", "stopped"],
    ]);
  });

  it("Stop with nothing queued stops at once", async () => {
    const server = await setup();
    select(14);
    await send("alone");
    await act(async () => fireEvent.click(screen.getByTestId("thread-stop")));
    await act(async () => {});
    expect(server.api.cancelEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("thread-stop-ask")).toBeNull();
  });

  it("a failed edit puts its prompt back in an empty composer", async () => {
    const server = await setup();
    select(14);
    await send("will fail");
    expect(input().value).toBe("");
    await act(async () => fireEvent.click(screen.getByTestId("thread-stop")));
    await act(async () => {});
    expect(input().value).toBe("will fail");
    expect(server.api.edit).toHaveBeenCalledTimes(1);
  });
});
