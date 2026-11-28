/** The Prompt tab as a thread (#256): progress, Stop, Retry, Edit and rerun, ↑/↓ history, reload. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type EditOptions, type EditRequest, type InspaApi, type SessionAction, type SessionInfo } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { ThreadView } from "./Thread.js";
import type { ThreadEntry } from "./threadModel.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const FILE = "src/billing/InvoiceTable.tsx";
const SRC = `${FILE}:42:7`;

function select() {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: APP,
        data: {
          type: "inspa:select",
          version: PROTOCOL_VERSION,
          src: SRC,
          source: { file: FILE, line: 42, column: 7 },
          component: "InvoiceTable",
          tag: "td",
          props: {},
          rect: { x: 0, y: 0, width: 10, height: 10 },
          label: `<InvoiceTable> ${FILE}:42`,
          text: "Northwind",
        },
      }),
    );
  });
}

/**
 * A fake server with a session and a thread, like the CLI: each edit streams a thread line and
 * progress; `hold()` makes the next edit wait until cancelled.
 */
function fakeServer() {
  const s: SessionInfo = { id: "s1", name: "Design session", cur: 0, steps: [{ n: 0, kind: "manual", at: "t0" }] };
  const entries: ThreadEntry[] = [];
  let holding = false;
  let cancel: (() => void) | undefined;
  let next = 1;
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (req: EditRequest, opts: EditOptions = {}) => {
      const id = `t${next++}`;
      const e: ThreadEntry = { id, prompt: req.prompt, selection: { src: req.selection.src }, status: "running", progress: [], files: [] };
      // Reference images (#269): the server lists them by ref, like the CLI.
      if (req.images?.length) {
        e.images = req.images.map((_, i) => ({ mediaType: "image/png", ref: `${id}/${i}`, src: `/api/session/thread/image?entry=${id}&i=${i}` }));
      }
      if (req.replaces) {
        e.replaces = req.replaces;
        const old = entries.find((x) => x.id === req.replaces);
        if (old) old.replacedBy = id;
      }
      entries.push(e);
      opts.onEvent?.({ type: "thread", id });
      opts.onEvent?.({ type: "started" });
      e.progress.push("Starting your agent…");
      opts.onEvent?.({ type: "agent-output", event: { type: "status", message: "FakeAgent: editing" } });
      e.progress.push("FakeAgent: editing");
      if (holding) {
        holding = false;
        await new Promise<void>((ok) => (cancel = ok));
        e.status = "stopped";
        e.error = "Cancelled from the Inspa UI";
        throw new ApiError("Cancelled from the Inspa UI", 500, "cancelled", []);
      }
      s.steps = s.steps.slice(0, s.cur + 1);
      s.steps.push({ n: s.steps.length, kind: "prompt", prompt: req.prompt, src: SRC, files: [FILE], at: `at-${id}` });
      s.cur = s.steps.length - 1;
      Object.assign(e, { status: "done", summary: `did ${req.prompt}`, files: [FILE], step: s.cur });
      return { ok: true, message: `did ${req.prompt}`, files: [FILE], thread: id };
    }),
    cancelEdit: vi.fn(async () => cancel?.()),
    undo: vi.fn(async () => ({ files: [FILE] })),
    getSession: vi.fn(async () => structuredClone(s)),
    getThread: vi.fn(async () =>
      structuredClone(entries).map((e) => {
        // Resolve steps like the CLI does: by checkpoint time.
        const n = s.steps.findIndex((x) => x.at === `at-${e.id}`);
        const { step: _drop, undone: _u, ...rest } = e;
        return n > 0 ? { ...rest, step: n, ...(n > s.cur ? { undone: true } : {}) } : rest;
      }),
    ),
    sessionDiff: vi.fn(async () => []),
    sessionAction: vi.fn(async (action: SessionAction, body: { n?: number } = {}) => {
      if (action === "undo") s.cur--;
      else if (action === "drop") {
        s.steps = s.steps.filter((x) => x.n !== body.n).map((x, i) => ({ ...x, n: i }));
        if (s.cur >= body.n!) s.cur--;
      }
      return { session: structuredClone(s), files: [FILE] };
    }),
  } satisfies InspaApi;
  return { api, s, entries, hold: () => (holding = true) };
}

async function setup(server = fakeServer()) {
  render(<App api={server.api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return server;
}

const input = () => screen.getByLabelText("Describe the change") as HTMLInputElement;
async function prompt(text: string) {
  fireEvent.change(input(), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
  });
  await act(async () => {});
}
const entries = () => screen.queryAllByTestId("thread-entry");
const stepRow = (n: number) => screen.getByTestId(`history-step-${n}`);

describe("prompt thread (#256)", () => {
  it("shows each prompt with its progress and result, and a diff link to its step", async () => {
    const server = await setup();
    select();
    await prompt("denser");
    await prompt("bolder");
    // Changes is one timeline (#1345): a finished prompt is the detail of its step's row, newest first.
    expect(entries().map((e) => e.dataset.status)).toEqual(["done", "done"]);
    expect(screen.queryByTestId("prompt-thread")).toBeNull();
    expect(stepRow(2).textContent).toContain("bolder");
    const first = within(stepRow(1)).getByTestId("thread-entry");
    expect(stepRow(1).textContent).toContain("denser");
    expect(within(first).queryByTestId("thread-prompt")).toBeNull(); // the row's title is the prompt
    expect(within(first).getByTestId("thread-status").textContent).toContain("did denser");
    expect(within(first).getByTestId("thread-files").textContent).toContain(FILE);
    expect(first.textContent).toContain("Starting your agent…");
    await act(async () => {
      fireEvent.click(screen.getByTestId("history-diff-1"));
    });
    expect(server.api.sessionDiff).toHaveBeenCalledWith({ step: 1 });
  });

  it("Stop cancels the running edit and shows Stopped; Retry reruns it on the same element", async () => {
    const server = await setup();
    select();
    server.hold();
    fireEvent.change(input(), { target: { value: "make it pop" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    });
    const running = entries()[0]!;
    expect(running.dataset.status).toBe("running");
    expect(within(running).getByTestId("thread-progress").textContent).toContain("FakeAgent: editing");
    await act(async () => {
      fireEvent.click(within(running).getByTestId("thread-stop"));
    });
    await act(async () => {});
    expect(server.api.cancelEdit).toHaveBeenCalled();
    expect(entries()[0]!.dataset.status).toBe("stopped");
    expect(within(entries()[0]!).getByTestId("thread-status").textContent).toContain("Stopped");

    // Retry works even with nothing selected: it reruns on the entry's element.
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    await act(async () => {
      fireEvent.click(within(entries()[0]!).getByTestId("thread-retry"));
    });
    await act(async () => {});
    expect(server.api.edit).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: "make it pop", selection: expect.objectContaining({ src: SRC }) }),
      expect.anything(),
    );
    expect(entries().map((e) => e.dataset.status)).toEqual(["stopped", "done"]);
    expect(server.s.cur).toBe(1);
  });

  it("Edit and rerun puts the prompt back and replaces its step (undo, then run), so History stays linear", async () => {
    const server = await setup();
    select();
    await prompt("denser");
    await prompt("bolder");
    await act(async () => {
      fireEvent.click(within(stepRow(2)).getByTestId("thread-rerun"));
    });
    expect(input().value).toBe("bolder");
    expect(screen.getByTestId("rerun-chip").textContent).toContain("replaces step 2");
    fireEvent.change(input(), { target: { value: "bolder and blue" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    });
    await act(async () => {});
    expect(server.api.sessionAction).toHaveBeenCalledWith("undo", {});
    expect(server.api.edit).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: "bolder and blue", replaces: "t2" }), expect.anything());
    expect(server.s.steps.map((x) => x.prompt ?? null)).toEqual([null, "denser", "bolder and blue"]);
    // The replaced prompt has no step any more, so it stays in the thread above the steps.
    const replaced = entries().filter((e) => e.hasAttribute("data-replaced"));
    expect(replaced).toHaveLength(1);
    expect(replaced[0]!.textContent).toContain("Replaced by a rerun");
    expect(within(screen.getByTestId("prompt-thread")).getAllByTestId("thread-entry")).toHaveLength(1);
    expect(stepRow(2).textContent).toContain("bolder and blue");
    expect(within(stepRow(2)).getByTestId("thread-entry").dataset.status).toBe("done");
    expect(screen.queryByTestId("rerun-chip")).toBeNull();

    // Rerunning an earlier step drops it instead.
    await act(async () => {
      fireEvent.click(within(stepRow(1)).getByTestId("thread-rerun"));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    });
    await act(async () => {});
    expect(server.api.sessionAction).toHaveBeenLastCalledWith("drop", { n: 1 });
    expect(server.s.steps.map((x) => x.prompt ?? null)).toEqual([null, "bolder and blue", "denser"]);
  });

  it("↑ / ↓ in an empty composer walk the session's prompts", async () => {
    await setup();
    select();
    await prompt("denser");
    await prompt("bolder");
    const key = (k: string) => fireEvent.keyDown(input(), { key: k });
    key("ArrowUp");
    expect(input().value).toBe("bolder");
    key("ArrowUp");
    expect(input().value).toBe("denser");
    key("ArrowDown");
    expect(input().value).toBe("bolder");
    key("ArrowDown");
    expect(input().value).toBe("");
    fireEvent.change(input(), { target: { value: "typing" } });
    key("ArrowUp");
    expect(input().value).toBe("typing");
  });

  it("survives switching tabs and a reload (read from the server)", async () => {
    const server = await setup();
    select();
    await prompt("denser");
    // The thread is the top of Changes (ui-revamp §10.3): it leaves with the Design tab and comes back.
    await act(async () => {
      openPanel("Inspector");
    });
    expect(entries()).toHaveLength(0);
    await act(async () => {
      openPanel("Prompt");
    });
    expect(entries()).toHaveLength(1);

    cleanup();
    await setup(server); // same server, new UI: the thread comes back from GET /api/session/thread
    await act(async () => {
      openPanel("Prompt"); // the panel opens on Design (Ink v8)
    });
    expect(entries()).toHaveLength(1);
    expect(stepRow(1).textContent).toContain("denser");
    expect(within(stepRow(1)).getByTestId("thread-entry").dataset.status).toBe("done");
  });

  it("an edit followed after a reload adds its step to History when it ends (#916)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const server = fakeServer();
      // The edit a previous page load started: running on the server, no step yet.
      server.entries.push({ id: "t0", prompt: "denser", selection: { src: SRC }, status: "running", progress: ["Starting your agent…"], files: [] });
      await setup(server);
      await act(async () => {
        openPanel("Prompt"); // the panel opens on Design (Ink v8)
      });
      expect(entries()[0]!.dataset.status).toBe("running");
      await act(async () => {
        fireEvent.click(screen.getByRole("tab", { name: /changes/i }));
      });
      expect(screen.queryByTestId("history-step-1")).toBeNull();

      // The job finishes on the server: the followed thread sees it, and History picks up the step.
      server.s.steps.push({ n: 1, kind: "prompt", prompt: "denser", src: SRC, files: [FILE], at: "at-t0" });
      server.s.cur = 1;
      Object.assign(server.entries[0]!, { status: "done", summary: "did denser", files: [FILE] });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
      await act(async () => {});
      expect(screen.getByTestId("history-step-1").textContent).toContain("denser");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ThreadView (#256)", () => {
  const base = { prompt: "p", selection: { src: SRC, component: "InvoiceTable" }, progress: [], files: [] };
  it("renders nothing for an empty thread", () => {
    const { container } = render(<ThreadView entries={[]} busy={false} onRetry={() => {}} onEditRerun={() => {}} />);
    expect(container.innerHTML).toBe("");
  });
  it("shows the actions each status allows, warnings and undone steps", () => {
    const list: ThreadEntry[] = [
      { ...base, id: "a", status: "running", progress: ["Starting your agent…"] },
      { ...base, id: "b", status: "error", error: "boom" },
      { ...base, id: "c", status: "done", files: ["a.tsx"], findings: [{ file: "a.tsx", line: 1, kind: "color", value: "#fff" }], step: 3, undone: true },
      { ...base, id: "d", status: "done", replacedBy: "e" },
    ];
    const onStop = vi.fn();
    render(<ThreadView entries={list} busy={false} onStop={onStop} onRetry={() => {}} onEditRerun={() => {}} onViewDiff={() => {}} />);
    const [a, b, c, d] = entries();
    expect(within(a!).getByTestId("thread-stop")).toBeTruthy();
    expect(within(a!).queryByTestId("thread-rerun")).toBeNull();
    fireEvent.click(within(a!).getByTestId("thread-stop"));
    expect(onStop).toHaveBeenCalled();
    expect(within(b!).getByTestId("thread-status").textContent).toContain("Failed · boom");
    expect(within(b!).getByTestId("thread-retry")).toBeTruthy();
    expect(within(c!).queryByTestId("thread-retry")).toBeNull();
    expect(within(c!).getByTestId("thread-warnings").textContent).toContain("1 off-system value");
    expect(c!.textContent).toContain("Step 3 is undone");
    expect(c!.textContent).toContain(`InvoiceTable · ${FILE}:42`);
    expect(within(d!).queryByTestId("thread-rerun")).toBeNull();
  });
});

describe("reference images in the composer (#269)", () => {
  const png = (name: string) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });
  const paste = (files: File[]) => fireEvent.paste(input(), { clipboardData: { files, types: ["Files"] } });

  it("paste / remove / pick images, send them with the prompt, show them in the thread, Retry resends by ref", async () => {
    const server = await setup();
    select();
    paste([png("a.png")]);
    const composer = await screen.findByTestId("composer-images");
    expect(within(composer).getAllByRole("img")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove image 1" }));
    expect(screen.queryByTestId("composer-images")).toBeNull();

    // A wrong type gets a clear message and isn't attached.
    paste([new File(["x"], "a.gif", { type: "image/gif" })]);
    expect((await screen.findByTestId("image-note")).textContent).toContain("only PNG, JPEG or WebP");
    // The file picker attaches too.
    fireEvent.change(screen.getByTestId("image-picker"), { target: { files: [png("b.png"), png("c.png")] } });
    await screen.findAllByAltText(/b\.png|c\.png/);
    expect(within(screen.getByTestId("composer-images")).getAllByRole("img")).toHaveLength(2);

    server.hold();
    await prompt("like this mock");
    const req = server.api.edit.mock.calls[0]![0];
    expect(req.images).toEqual([
      { mediaType: "image/png", data: "iVBORw==", name: "b.png" },
      { mediaType: "image/png", data: "iVBORw==", name: "c.png" },
    ]);
    const entry = (await screen.findAllByTestId("thread-entry"))[0]!;
    expect(within(within(entry).getByTestId("thread-images")).getAllByRole("img")).toHaveLength(2);

    // Stop, then Retry: the same images go again, by reference to the server's copy.
    await act(async () => fireEvent.click(within(entry).getByTestId("thread-stop")));
    await screen.findByTestId("thread-retry");
    await act(async () => fireEvent.click(screen.getByTestId("thread-retry")));
    expect(server.api.edit.mock.calls[1]![0].images).toEqual([{ ref: "t1/0" }, { ref: "t1/1" }]);
  });
});

describe("Figma frame links in the composer (#738)", () => {
  const LINK = "https://www.figma.com/design/AbC123xyz/Invoices?node-id=12-34";
  const png = new File([new Uint8Array([137, 80, 78, 71])], "frame.png", { type: "image/png" });

  it("shows a pasted figma.com link as an attached frame and sends it in the prompt", async () => {
    const server = await setup();
    select();
    expect(screen.queryByTestId("figma-chip")).toBeNull();
    fireEvent.change(input(), { target: { value: `build this ${LINK}` } });
    const chip = screen.getByTestId("figma-chip");
    expect(chip.textContent).toContain("Figma frame 12:34");
    expect(chip.textContent).toContain("attach a PNG of it");
    // With an image of the frame attached, the hint goes away.
    fireEvent.paste(input(), { clipboardData: { files: [png], types: ["Files"] } });
    await screen.findByTestId("composer-images");
    expect(screen.getByTestId("figma-chip").textContent).not.toContain("attach a PNG");
    server.hold();
    await prompt(`build this ${LINK}`);
    const req = server.api.edit.mock.calls[0]![0];
    expect(req.prompt).toContain(LINK);
    expect(req.images).toHaveLength(1);
  });

  it("ignores links that are not Figma designs", async () => {
    await setup();
    select();
    fireEvent.change(input(), { target: { value: "like https://example.com/design/x" } });
    expect(screen.queryByTestId("figma-chip")).toBeNull();
  });
});
