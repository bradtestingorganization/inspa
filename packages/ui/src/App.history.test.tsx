/** The History panel and session undo/redo (#205). */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InspaApi, type SessionAction, type SessionInfo } from "./api.js";
import { App } from "./App.js";
import { addStyle, designPrompt } from "./design.js";
import { elementChip, HistoryPanel, stepElements, stepTitle, withoutFilePaths } from "./History.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const FILE = "src/billing/InvoiceTable.tsx";

function select() {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: APP,
        data: {
          type: "inspa:select",
          version: PROTOCOL_VERSION,
          src: `${FILE}:42:7`,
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

/** A fake server session: edits append steps, actions move `cur` like the real one. */
function fakeServer(initial: string[] = []) {
  const s: SessionInfo = {
    id: "s1",
    name: "Design session",
    cur: 0,
    steps: [{ n: 0, kind: "manual", summary: "Session start", at: "2026-11-06T10:00:00Z" }],
  };
  const add = (prompt: string) => {
    s.steps = s.steps.slice(0, s.cur + 1);
    s.steps.push({ n: s.steps.length, kind: "prompt", prompt, src: `${FILE}:42:7`, component: "InvoiceTable", files: [FILE], at: "2026-11-06T10:01:00Z" });
    s.cur = s.steps.length - 1;
  };
  initial.forEach(add);
  const snap = () => structuredClone(s);
  let conflict = false;
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (req: { prompt: string }) => {
      add(req.prompt);
      return { ok: true, message: `did ${req.prompt}`, files: [FILE] };
    }),
    undo: vi.fn(async () => ({ files: [FILE] })),
    getSession: vi.fn(async () => (s.steps.length ? snap() : null)),
    sessionAction: vi.fn(async (action: SessionAction, body: { n?: number } = {}) => {
      if (conflict) throw new ApiError(`Can't undo: ${FILE} was edited outside Inspa since this step. Nothing was changed.`, 409, "conflict", [FILE]);
      if (action === "undo") s.cur--;
      else if (action === "redo") s.cur++;
      else if (action === "goto") s.cur = body.n!;
      else if (action === "drop") {
        s.steps = s.steps.filter((x) => x.n !== body.n).map((x, i) => ({ ...x, n: i }));
        if (s.cur >= body.n!) s.cur--;
      }
      return { session: snap(), files: [FILE] };
    }),
  } satisfies InspaApi;
  return { api, s, setConflict: (v: boolean) => (conflict = v) };
}

async function setup(initial: string[] = []) {
  const server = fakeServer(initial);
  render(<App api={server.api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return server;
}

async function runEdit(prompt: string) {
  select();
  fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: prompt } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
  });
  await act(async () => {});
}

async function openHistory() {
  await act(async () => {
    openPanel("History");
  });
  return screen.getByTestId("history-panel");
}

const button = (name: RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("History panel (#205)", () => {
  it("lists three edits newest first with prompt, element chip, files and the current marker", async () => {
    await setup();
    await runEdit("denser");
    await runEdit("bolder");
    await runEdit("bluer");
    const panel = await openHistory();
    const items = within(panel).getAllByRole("listitem").filter((li) => li.dataset.testid?.startsWith("history-step-"));
    expect(items.map((li) => li.dataset.testid)).toEqual(["history-step-3", "history-step-2", "history-step-1", "history-step-0"]);
    const top = screen.getByTestId("history-step-3");
    expect(top.textContent).toContain("bluer");
    expect(top.textContent).toContain(`InvoiceTable · ${FILE}:42`);
    expect(top.textContent).toContain(FILE);
    expect(top.textContent).toContain("current");
    expect(screen.getByTestId("history-step-0").textContent).toContain("Session start");
  });

  it("undo twice and redo through the top bar, with steps marked undone", async () => {
    const { api } = await setup();
    await runEdit("denser");
    await runEdit("bolder");
    await runEdit("bluer");
    expect(button(/^redo$/i).disabled).toBe(true);
    await act(async () => fireEvent.click(button(/^undo$/i)));
    await act(async () => fireEvent.click(button(/^undo$/i)));
    expect(api.sessionAction).toHaveBeenNthCalledWith(1, "undo", {});
    expect(api.sessionAction).toHaveBeenNthCalledWith(2, "undo", {});
    expect(api.undo).not.toHaveBeenCalled();
    await openHistory();
    expect(screen.getByTestId("history-step-1").textContent).toContain("current");
    expect(screen.getByTestId("history-step-3").textContent).toContain("undone");
    expect(screen.getByTestId("history-note").textContent).toBe(`Undid step 2 — ${FILE} changed.`);
    await act(async () => fireEvent.click(button(/^redo$/i)));
    expect(api.sessionAction).toHaveBeenLastCalledWith("redo", {});
    expect(screen.getByTestId("history-step-2").textContent).toContain("current");
  });

  it("clicking a step jumps there; Drop removes one", async () => {
    const { api } = await setup(["denser", "bolder", "bluer"]);
    await openHistory();
    await act(async () => fireEvent.click(within(screen.getByTestId("history-step-1")).getByRole("button", { name: /denser/ })));
    expect(api.sessionAction).toHaveBeenLastCalledWith("goto", { n: 1 });
    expect(screen.getByTestId("history-step-1").textContent).toContain("current");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Drop step 2" })));
    expect(api.sessionAction).toHaveBeenLastCalledWith("drop", { n: 2 });
    expect(screen.queryByTestId("history-step-3")).toBeNull();
    expect(screen.getByTestId("history-note").textContent).toContain("Dropped step 2");
  });

  it("shows a conflict with its files and a plain explanation", async () => {
    const server = await setup(["denser"]);
    await openHistory();
    server.setConflict(true);
    await act(async () => fireEvent.click(button(/^undo$/i)));
    const note = screen.getByTestId("history-note");
    expect(note.getAttribute("role")).toBe("alert");
    expect(note.textContent).toContain("edited outside Inspa");
    expect(within(note).getByText(FILE)).toBeTruthy();
    expect(screen.getByTestId("history-step-1").textContent).toContain("current");
  });

  it("picks up the session after a restart, and refines from its prompts", async () => {
    const { api } = await setup(["denser", "bolder"]);
    expect(screen.getByTestId("session-name").textContent).toBe("Design session");
    expect(button(/^undo$/i).disabled).toBe(false);
    await runEdit("bluer");
    // The earlier steps are the chain: the edit is not sent as "fresh".
    expect(api.edit.mock.calls[0]![0]).not.toHaveProperty("fresh");
  });

  it("⌘/Ctrl+Z undoes and ⌘/Ctrl+Shift+Z redoes, but not inside a text field", async () => {
    const { api } = await setup(["denser", "bolder"]);
    await act(async () => fireEvent.keyDown(window, { key: "z", ctrlKey: true }));
    expect(api.sessionAction).toHaveBeenLastCalledWith("undo", {});
    await act(async () => fireEvent.keyDown(window, { key: "Z", metaKey: true, shiftKey: true }));
    expect(api.sessionAction).toHaveBeenLastCalledWith("redo", {});
    expect(api.sessionAction).toHaveBeenCalledTimes(2);
    const input = screen.getByLabelText("Describe the change");
    await act(async () => fireEvent.keyDown(input, { key: "z", ctrlKey: true }));
    expect(api.sessionAction).toHaveBeenCalledTimes(2);
  });

  it("shows an empty state before the first edit", async () => {
    await setup();
    const panel = await openHistory();
    expect(panel.textContent).toContain("Every edit you make becomes a step here");
  });
});

describe("History helpers", () => {
  it("formats the element chip and step titles", () => {
    expect(elementChip({ src: `${FILE}:42:7`, component: "InvoiceTable" })).toBe(`InvoiceTable · ${FILE}:42`);
    expect(elementChip({ src: "a.tsx:3" })).toBe("a.tsx:3");
    expect(elementChip({})).toBeNull();
    expect(stepTitle({ n: 2, kind: "manual", summary: "Edits made outside Inspa", at: "" })).toBe("Edits made outside Inspa");
    expect(stepTitle({ n: 2, kind: "variant", at: "" })).toBe("Option");
  });

  it("a direct edit's step reads as a short line, and in Simple no headline names a file (#187)", () => {
    const prompt = designPrompt(addStyle([], { src: `${FILE}:33:13`, component: "Button", tag: "button" }, [{ prop: "padding", value: "var(--space-3)", token: "--space-3" }]));
    expect(prompt).toContain(`${FILE}:33`);
    const step = { n: 1, kind: "prompt", prompt, summary: "Changed the padding.", at: "" };
    expect(stepTitle(step)).toBe("Padding to space-3 on Button");
    expect(stepTitle(step, { filePaths: false })).toBe("Padding to space-3 on Button");
    // A typed prompt keeps its words in Pro; Simple drops the path and the word that named it.
    const typed = { n: 2, kind: "prompt", prompt: `Make the button at ${FILE}:33 calmer`, at: "" };
    expect(stepTitle(typed)).toBe(`Make the button at ${FILE}:33 calmer`);
    expect(stepTitle(typed, { filePaths: false })).toBe("Make the button calmer");
    expect(stepTitle({ n: 3, kind: "inspector", prompt: "Set color in src/components/Button.css (.btn)", at: "" }, { filePaths: false })).toBe("Set color (.btn)");
    expect(stepTitle({ n: 4, kind: "inspector", prompt: `${FILE}:33`, at: "" }, { filePaths: false })).toBe("Style");
    expect(withoutFilePaths("Paste style from Card (src/Card.tsx:3, src/Card.css) onto Button.")).toBe("Paste style from Card onto Button.");
  });
});

describe("History multi-select steps (#277)", () => {
  const multi = {
    n: 1,
    kind: "prompt",
    prompt: "same padding",
    src: `${FILE}:42:7`,
    component: "InvoiceTable",
    also: [{ src: `${FILE}:50:7`, component: "Button" }, { src: "src/App.tsx:9:3" }],
    at: "2026-11-06T10:01:00Z",
  };

  it("names every element: '<chip> +N more' with each call site in the title", () => {
    expect(stepElements(multi)).toEqual({
      text: `InvoiceTable · ${FILE}:42 +2 more`,
      title: `3 elements:\nInvoiceTable · ${FILE}:42\nButton · ${FILE}:50\nsrc/App.tsx:9`,
    });
    expect(stepElements({ src: `${FILE}:42:7`, component: "InvoiceTable" })).toEqual({ text: `InvoiceTable · ${FILE}:42`, title: `InvoiceTable · ${FILE}:42` });
    expect(stepElements({})).toBeNull();
  });

  it("renders the multi-select chip in the History panel", () => {
    const session: SessionInfo = {
      id: "s1",
      name: "Design session",
      cur: 1,
      steps: [{ n: 0, kind: "manual", summary: "Session start", at: "2026-11-06T10:00:00Z" }, multi],
    };
    render(<HistoryPanel session={session} busy={false} note={null} onGoto={() => {}} onDrop={() => {}} />);
    const chip = screen.getByTestId("history-element-1");
    expect(chip.textContent).toBe(`InvoiceTable · ${FILE}:42 +2 more`);
    expect(chip.getAttribute("title")).toContain(`Button · ${FILE}:50`);
    expect(chip.getAttribute("title")).toContain("src/App.tsx:9");
  });
});
