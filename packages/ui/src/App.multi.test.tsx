import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditResult, InspaApi } from "./api.js";
import { App } from "./App.js";
import { LayersPanel } from "./LayersPanel.js";
import { sharedStyles } from "./multiselect.js";
import {
  multiChipLabel,
  multiItemLabel,
  multiTarget,
  PROTOCOL_VERSION,
  selectedNodeIds,
  selectionFromMessage,
  selectionsFromMessage,
  type SelectMessage,
} from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const BUTTON = "src/ui/Button.tsx:5:3";
const SAVE = "src/billing/InvoicesPage.tsx:33:13";
const CANCEL = "src/billing/InvoicesPage.tsx:34:13";

function info(usage: string, text: string, nodeId: string) {
  return {
    src: BUTTON,
    source: { file: "src/ui/Button.tsx", line: 5, column: 3 },
    component: "Button",
    usage,
    tag: "button",
    props: { variant: "primary" },
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: `<Button> src/ui/Button.tsx:5`,
    text,
    nodeId,
  };
}

/** What the overlay posts after shift-clicking Save, then Cancel. */
function multiMsg(): SelectMessage {
  const save = info(SAVE, "Save", "n1");
  const cancel = info(CANCEL, "Cancel", "n2");
  return { type: "inspa:select", version: PROTOCOL_VERSION, ...cancel, multi: [save, cancel] };
}

function singleMsg(): SelectMessage {
  return { type: "inspa:select", version: PROTOCOL_VERSION, ...info(SAVE, "Save", "n1") };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

const STYLE = { padding: "8px", "border-radius": "4px", color: "rgb(255, 255, 255)", display: "inline-block" };

function mockApi(edit?: (req: EditRequest) => Promise<EditResult>): InspaApi & { edit: ReturnType<typeof vi.fn> } {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({
      files: ["src/tokens.css"],
      tokens: [
        { name: "--space-2", value: "8px", file: "src/tokens.css" },
        { name: "--space-3", value: "12px", file: "src/tokens.css" },
      ],
    })),
    edit: vi.fn(edit ?? (async () => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"] }))),
  };
}

async function setup(api = mockApi()) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  return { api, spy, sent: () => spy.mock.calls.map((c) => c[0] as { type: string; [k: string]: unknown }) };
}

describe("multi-select protocol helpers (#257)", () => {
  it("a select without multi is one element (older overlays keep working)", () => {
    const msg = singleMsg();
    expect(selectionsFromMessage(msg)).toEqual([selectionFromMessage(msg)]);
    expect(selectedNodeIds(msg)).toEqual([]);
    expect("multi" in selectionFromMessage(multiMsg())).toBe(false);
  });

  it("reads every element of a multi-selection, oldest first", () => {
    const all = selectionsFromMessage(multiMsg());
    expect(all.map((s) => s.usage)).toEqual([SAVE, CANCEL]);
    expect(all.some((s) => "nodeId" in s)).toBe(false);
    expect(selectedNodeIds(multiMsg())).toEqual(["n1", "n2"]);
    expect(multiChipLabel(all)).toBe("2 elements");
    expect(multiItemLabel(all[0]!)).toBe("<Button> InvoicesPage.tsx:33");
  });

  it("multiTarget: the primary at its call site, the others in also (deduplicated)", () => {
    const all = selectionsFromMessage(multiMsg());
    const t = multiTarget([...all, all[1]!])!;
    expect(t.src).toBe(CANCEL);
    expect(t.scope).toBe("instance");
    expect(t.also).toEqual([{ src: SAVE, component: "Button", usage: SAVE, props: { variant: "primary" } }]);
    expect(multiTarget([all[0]!])!.also).toBeUndefined();
    expect(multiTarget([])).toBeNull();
  });

  it("sharedStyles keeps equal values and lists the ones that differ", () => {
    expect(sharedStyles([{ a: "1", b: "2" }, { a: "1", b: "3" }])).toEqual({ style: { a: "1" }, mixed: ["b"] });
    expect(sharedStyles([{ a: "1" }, undefined])).toBeNull();
    expect(sharedStyles([])).toBeNull();
  });
});

describe("multi-select in the app (#257)", () => {
  it("shows N elements with a list, and one prompt sends every element in one edit", async () => {
    const { api } = await setup();
    post(multiMsg());
    expect(screen.getByTestId("selection-chip").textContent).toContain("2 elements");
    const items = within(screen.getByTestId("selection-list")).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["<Button> InvoicesPage.tsx:33", "<Button> InvoicesPage.tsx:34"]);
    // Both are instances of a shared component, so the scope pills show (#1368); "These instances"
    // is the default: each element is edited at its own call site.
    expect((within(screen.getByTestId("scope-choice")).getByLabelText(/These instances/) as HTMLInputElement).checked).toBe(true);
    // Options are allowed: both elements are in one file (#1368).
    expect((screen.getByTestId("options-x3") as HTMLButtonElement).disabled).toBe(false);

    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "same padding on all of these" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toBe("same padding on all of these");
    expect(req.selection.src).toBe(CANCEL);
    expect(req.selection.also?.map((a) => a.src)).toEqual([SAVE]);
  });

  it("a plain click (single select) goes back to one element; Esc and × clear", async () => {
    const { sent } = await setup();
    post(multiMsg());
    post(singleMsg());
    expect(screen.queryByTestId("selection-list")).toBeNull();
    expect(screen.getByTestId("selection-chip").textContent).toContain("<Button>");

    post(multiMsg());
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(screen.getByTestId("selection-chip").textContent).toContain("Click an element");
    expect(sent().at(-1)).toMatchObject({ type: "inspa:clear" });

    post(multiMsg());
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByTestId("selection-list")).toBeNull();
  });

  it("inspector: shared values, Mixed where they differ, and Apply edits every element in one step", async () => {
    const { api } = await setup();
    openPanel("Inspector");
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: BUTTON, usage: SAVE, style: STYLE });
    post({
      type: "inspa:computed-style",
      version: PROTOCOL_VERSION,
      src: BUTTON,
      usage: CANCEL,
      style: { ...STYLE, padding: "12px" },
    });
    post(multiMsg());
    const panel = screen.getByRole("complementary", { name: "Inspector" });
    await within(panel).findByRole("button", { name: "Larger padding" });
    expect(within(panel).getByTestId("inspector-target").textContent).toBe("2 elements");
    const padding = within(panel).getByLabelText("Padding") as HTMLInputElement;
    expect(padding.value).toBe("");
    expect(padding.placeholder).toBe("Mixed");
    expect((within(panel).getByLabelText("Radius") as HTMLInputElement).value).toBe("4px");

    fireEvent.change(padding, { target: { value: "var(--space-3)" } });
    expect(padding.value).toBe("var(--space-3)");
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    // One prompt naming both call sites, and both targets in the request.
    expect(req.prompt).toContain("InvoicesPage.tsx:33");
    expect(req.prompt).toContain("InvoicesPage.tsx:34");
    expect(req.prompt.match(/- padding: var\(--space-3\)/g)).toHaveLength(2);
    expect([req.selection.src, ...(req.selection.also ?? []).map((a) => a.src)].sort()).toEqual([SAVE, CANCEL]);
  });

  it("the Layers panel highlights every selected node and shift-click sends toggle", async () => {
    const { sent } = await setup();
    post({
      type: "inspa:tree",
      version: PROTOCOL_VERSION,
      nodes: [
        { id: "n1", kind: "component", label: "Button", component: "Button", tag: "button", src: BUTTON, usage: SAVE, children: [] },
        { id: "n2", kind: "component", label: "Button", component: "Button", tag: "button", src: BUTTON, usage: CANCEL, children: [] },
      ],
      selected: null,
    });
    post(multiMsg());
    const rows = screen.getAllByRole("treeitem");
    expect(rows.map((r) => r.getAttribute("aria-selected"))).toEqual(["true", "true"]);
    fireEvent.click(rows[0]!, { shiftKey: true });
    expect(sent().at(-1)).toMatchObject({ type: "inspa:select-node", id: "n1", toggle: true });
    fireEvent.click(rows[1]!);
    expect(sent().at(-1)).toEqual({ type: "inspa:select-node", version: PROTOCOL_VERSION, id: "n2" });
  });
});

describe("multi-select scope: these instances or their components (#1368)", () => {
  const CARD = "src/components/Card.tsx:5:10";
  const CARD_USE = "src/billing/InvoicesPage.tsx:37:7";
  const TITLE = "src/layout/PageHeader.tsx:15:9";
  const card = () => ({ ...info(CARD_USE, "", "n3"), src: CARD, source: { file: "src/components/Card.tsx", line: 5, column: 10 }, component: "Card", tag: "section" });
  const title = () => {
    const { usage: _u, ...rest } = info("", "Invoices", "n4");
    return { ...rest, src: TITLE, source: { file: "src/layout/PageHeader.tsx", line: 15, column: 9 }, component: "PageHeader", tag: "h1" };
  };
  const select = (...els: Array<ReturnType<typeof info> | ReturnType<typeof title>>): SelectMessage =>
    ({ type: "inspa:select", version: PROTOCOL_VERSION, ...els[els.length - 1]!, multi: els }) as SelectMessage;
  const withUses = (uses: Record<string, number>, edit?: (req: EditRequest) => Promise<EditResult>) => {
    const api = { ...mockApi(edit), usages: vi.fn(async (name: string) => uses[name] ?? 0) };
    return api;
  };
  const pills = () => within(screen.getByTestId("scope-choice"));
  const send = async (text: string) => {
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  };

  it("two Buttons: the pills say how many components and uses, and Their components edits Button.tsx once", async () => {
    const api = withUses({ Button: 4 });
    await setup(api);
    post(multiMsg());
    await act(async () => {});
    expect(api.usages).toHaveBeenCalledWith("Button");
    expect(pills().getByLabelText(/Their components/).parentElement!.textContent).toBe("Their components (1 component, 4 uses)");
    expect(screen.queryByTestId("scope-components-note")).toBeNull();

    fireEvent.click(pills().getByLabelText(/Their components/));
    expect(screen.getByTestId("scope-components-note").textContent).toBe("Changes <Button> once, in its own file: 4 uses in your app change.");
    await send("rounder corners");
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const sel = (api.edit.mock.calls[0]![0] as EditRequest).selection;
    // One target: the component's definition. Not the two call sites.
    expect(sel).toMatchObject({ src: BUTTON, scope: "component", uses: 4, component: "Button" });
    expect(sel.also).toBeUndefined();
  });

  it("several components and a plain element: each definition once, the plain element in place", async () => {
    const api = withUses({ Button: 4, Card: 2 });
    await setup(api);
    post(select(info(SAVE, "Save", "n1"), title(), info(CANCEL, "Cancel", "n2"), card()));
    await act(async () => {});
    expect(screen.getByTestId("scope-components-count").textContent).toBe("(2 components, 6 uses)");
    fireEvent.click(pills().getByLabelText(/Their components/));
    expect(screen.getByTestId("scope-components-note").textContent).toBe(
      "Changes <Button>, <Card> once each, in their own files: 6 uses in your app change. The 1 other element is changed in place.",
    );
    await send("more compact");
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const sel = (api.edit.mock.calls[0]![0] as EditRequest).selection;
    expect(sel).toMatchObject({ src: CARD, scope: "component", uses: 2 });
    expect(sel.also).toEqual([
      { src: BUTTON, component: "Button", usage: CANCEL, scope: "component", uses: 4 },
      { src: TITLE, component: "PageHeader", props: { variant: "primary" } },
    ]);
  });

  it("no pills when no selected element is a component instance; a new selection goes back to These instances", async () => {
    const api = withUses({ Button: 4 });
    await setup(api);
    post(select(title(), { ...title(), src: "src/layout/PageHeader.tsx:16:9", nodeId: "n5" }));
    expect(screen.queryByTestId("scope-choice")).toBeNull();
    post(multiMsg());
    await act(async () => {});
    fireEvent.click(pills().getByLabelText(/Their components/));
    expect((pills().getByLabelText(/Their components/) as HTMLInputElement).checked).toBe(true);
    post(select(info(SAVE, "Save", "n1"), card()));
    await act(async () => {});
    expect((pills().getByLabelText(/These instances/) as HTMLInputElement).checked).toBe(true);
  });

  it("options: allowed when every element is in one file, otherwise the control says why", async () => {
    await setup(withUses({ Button: 4, Card: 2 }));
    post(multiMsg());
    const options = () => screen.getByTestId("options-x3") as HTMLButtonElement;
    expect(options().disabled).toBe(false);
    expect(options().title).toBe("Ask for 3 options instead of one edit (Shift+Enter)");
    // A Button's call site and the page title are in two files.
    post(select(info(SAVE, "Save", "n1"), title()));
    expect(options().disabled).toBe(true);
    expect(options().title).toBe("Options need every selected element in one file; these are in 2 files (PageHeader.tsx, InvoicesPage.tsx)");
    // Two Buttons as their component: one file again.
    post(multiMsg());
    await act(async () => {});
    fireEvent.click(pills().getByLabelText(/Their components/));
    expect(options().disabled).toBe(false);
  });

  it("options for a one-file multi-selection are created on every selected element", async () => {
    const api = withUses({ Button: 4 });
    const create = vi.fn(() => new Promise<never>(() => {})); // stays pending: only the request matters here
    render(<App api={api} variantsClient={{ create } as never} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    post(multiMsg());
    fireEvent.click(screen.getByTestId("options-x3"));
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "make these pop" } });
    fireEvent.submit(screen.getByLabelText("Describe the change").closest("form")!);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const req = (create.mock.calls[0] as unknown as [{ n: number; selection: EditRequest["selection"] }])[0];
    expect(req.n).toBe(3);
    expect(req.selection.src).toBe(CANCEL);
    expect(req.selection.also?.map((a) => a.src)).toEqual([SAVE]);
    expect(api.edit).not.toHaveBeenCalled();
  });

  it("Preview across usages works for several components", async () => {
    const api = withUses({ Button: 4, Card: 2 });
    const previewComponent = vi.fn(
      () =>
        new Promise<never>(() => {
          /* stays pending: the sheet shows what is being previewed */
        }),
    );
    render(<App api={api} variantsClient={{ create: vi.fn(), previewComponent } as never} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    post(select(info(SAVE, "Save", "n1"), card()));
    await act(async () => {});
    // Not offered for "These instances": nothing shared changes.
    expect(screen.queryByTestId("preview-component")).toBeNull();
    fireEvent.click(pills().getByLabelText(/Their components/));
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "softer corners" } });
    fireEvent.click(screen.getByTestId("preview-component"));
    await waitFor(() => expect(previewComponent).toHaveBeenCalledTimes(1));
    const req = (previewComponent.mock.calls[0] as unknown as [{ prompt: string; selection: EditRequest["selection"] }])[0];
    expect(req.prompt).toBe("softer corners");
    expect(req.selection).toMatchObject({ src: CARD, scope: "component", uses: 2 });
    expect(req.selection.also).toEqual([{ src: BUTTON, component: "Button", usage: SAVE, scope: "component", uses: 4 }]);
    expect(screen.getByTestId("component-preview").getAttribute("aria-label")).toBe("Preview the <Card>, <Button> change");
    expect(api.edit).not.toHaveBeenCalled();
  });
});

describe("a multi-select across files runs one call per file (#1367)", () => {
  const groupsDone = [
    { file: "src/billing/InvoicesPage.tsx", elements: 2, ok: true, changed: ["src/billing/InvoicesPage.tsx"], durationMs: 900 },
    { file: "src/components/Card.tsx", elements: 1, ok: false, changed: [], error: "This part could not be made inside src/components/Card.tsx: it needs another file. It was left unchanged.", durationMs: 400 },
  ];

  it("progress is per file while it runs; a failed file asks: keep what landed, or discard all", async () => {
    let finish!: (r: EditResult) => void;
    const api = mockApi();
    api.edit.mockImplementation(async (_req: EditRequest, opts?: { onEvent?: (e: Record<string, unknown>) => void }) => {
      const ev = opts!.onEvent!;
      ev({ type: "thread", id: "t1" });
      ev({ type: "group", index: 0, of: 2, file: "src/billing/InvoicesPage.tsx", elements: 2, state: "queued" });
      ev({ type: "group", index: 1, of: 2, file: "src/components/Card.tsx", elements: 1, state: "queued" });
      ev({ type: "group", index: 0, of: 2, file: "src/billing/InvoicesPage.tsx", elements: 2, state: "running" });
      ev({ type: "agent-output", event: { type: "file-changed", message: "Edited src/billing/InvoicesPage.tsx" }, group: { index: 0, file: "src/billing/InvoicesPage.tsx" } });
      return new Promise<EditResult>((r) => (finish = r));
    });
    const undo = vi.fn(async () => ({ files: ["src/billing/InvoicesPage.tsx"] }));
    await setup({ ...api, undo } as never);
    post(multiMsg());
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "make these match" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    openPanel("Prompt");
    const rows = await screen.findAllByTestId("thread-group");
    expect(rows.map((r) => [r.getAttribute("data-state"), r.textContent])).toEqual([
      ["running", "InvoicesPage.tsxEdited src/billing/InvoicesPage.tsx"],
      ["queued", "Card.tsxWaiting"],
    ]);
    // The same lines are in the entry's progress, each with its file's name.
    expect(screen.getByTestId("thread-progress").textContent).toContain("InvoicesPage.tsx: Edited src/billing/InvoicesPage.tsx");

    await act(async () => finish({ ok: true, message: "1 of 2 files changed.", files: ["src/billing/InvoicesPage.tsx"], groups: groupsDone, partial: true, thread: "t1" }));
    const ask = await screen.findByTestId("thread-partial");
    expect(ask.textContent).toContain("1 of 2 files changed. Left unchanged: Card.tsx.");
    expect(ask.textContent).toContain("it needs another file");
    expect(screen.queryByTestId("thread-groups")).toBeNull();
  });

  it("the choice: Keep what landed keeps the note and drops the buttons; Discard all undoes the step", async () => {
    const { PartialResult } = await import("./GroupProgress.js");
    const { parseGroupResults, isPartial } = await import("./editGroups.js");
    const groups = parseGroupResults(groupsDone)!;
    expect(isPartial(groups)).toBe(true);
    const onKeep = vi.fn();
    const onDiscard = vi.fn();
    const { rerender } = render(<PartialResult groups={groups} ask onKeep={onKeep} onDiscard={onDiscard} />);
    fireEvent.click(screen.getByTestId("partial-discard"));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("partial-keep"));
    expect(onKeep).toHaveBeenCalledTimes(1);
    rerender(<PartialResult groups={groups} ask={false} onKeep={onKeep} onDiscard={onDiscard} />);
    expect(screen.queryByTestId("partial-keep")).toBeNull();
    expect(screen.getByTestId("thread-partial").textContent).toContain("Left unchanged: Card.tsx.");
  });

  it("threadReducer: group events fill the entry's calls; a partial result asks until kept", async () => {
    const { threadReducer, eventAction, EMPTY_THREAD } = await import("./threadModel.js");
    const { describeEvent } = await import("./api.js");
    let s = threadReducer(EMPTY_THREAD, { type: "start", id: "local-1", prompt: "p", selection: { src: SAVE } });
    const feed = (e: Record<string, unknown>) => {
      const a = eventAction("local-1", e as never, describeEvent);
      if (a) s = threadReducer(s, a);
    };
    feed({ type: "group", index: 0, of: 2, file: "src/a/A.tsx", elements: 2, state: "queued" });
    feed({ type: "group", index: 1, of: 2, file: "src/b/B.tsx", elements: 1, state: "running" });
    feed({ type: "agent-output", event: { type: "status", message: "Reading" }, group: { index: 1, file: "src/b/B.tsx" } });
    feed({ type: "group", index: 1, of: 2, file: "src/b/B.tsx", elements: 1, state: "failed", message: "needs C.tsx" });
    expect(s.entries[0]!.groups).toEqual([
      { file: "src/a/A.tsx", elements: 2, state: "queued" },
      { file: "src/b/B.tsx", elements: 1, state: "failed", step: "Reading", error: "needs C.tsx" },
    ]);
    expect(s.entries[0]!.progress).toEqual(["B.tsx: started", "B.tsx: Reading", "B.tsx: failed. needs C.tsx"]);
    const { parseGroupResults } = await import("./editGroups.js");
    s = threadReducer(s, { type: "done", id: "local-1", files: ["src/a/A.tsx"], groups: parseGroupResults([{ file: "src/a/A.tsx", ok: true }, { file: "src/b/B.tsx", ok: false, error: "needs C.tsx" }])! });
    expect(s.entries[0]!.partial).toBe("ask");
    // The server's list has no calls: what this tab saw is kept across a refresh.
    s = threadReducer(s, { type: "load", entries: [{ ...s.entries[0]!, groups: undefined, partial: undefined } as never] });
    expect(s.entries[0]!.partial).toBe("ask");
    expect(s.entries[0]!.groups).toHaveLength(2);
    s = threadReducer(s, { type: "partial-kept", id: "local-1" });
    expect(s.entries[0]!.partial).toBe("kept");
    // A change whose calls all landed asks nothing.
    let ok = threadReducer(EMPTY_THREAD, { type: "start", id: "x", prompt: "p", selection: { src: SAVE } });
    ok = threadReducer(ok, { type: "done", id: "x", files: [], groups: parseGroupResults([{ file: "a", ok: true }, { file: "b", ok: true }])! });
    expect(ok.entries[0]!.partial).toBeUndefined();
  });
});

describe("LayersPanel multi-select (#257)", () => {
  it("marks selectedIds as selected", () => {
    const onSelect = vi.fn();
    render(
      <LayersPanel
        tree={[{ id: "a", kind: "element", label: "h1", component: "P", tag: "h1", src: "src/P.tsx:1:1", children: [] }]}
        selectedId={null}
        selectedIds={["a"]}
        onSelect={onSelect}
        onHover={() => {}}
      />,
    );
    expect(screen.getByRole("treeitem").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("treeitem"), { shiftKey: true });
    expect(onSelect).toHaveBeenCalledWith("a", true);
  });
});

describe("multi-select in the prompt thread (#257)", () => {
  it("a multi-select prompt is one thread entry that names the other elements", async () => {
    const { parseThread } = await import("./threadModel.js");
    const [entry] = parseThread({ entries: [
      {
        id: "t1",
        prompt: "make these match",
        status: "done",
        selection: { src: CANCEL, component: "Button", also: [{ src: SAVE, component: "Button" }, { bad: 1 }] },
        progress: [],
        files: [],
      },
    ] });
    expect(entry!.selection.also).toEqual([{ src: SAVE, component: "Button" }]);
  });
});

describe("Select matching (#445)", () => {
  const PILL = "src/components/StatusPill.tsx:16:10";
  function pill(text: string, nodeId: string) {
    return {
      src: PILL,
      source: { file: "src/components/StatusPill.tsx", line: 16, column: 10 },
      component: "StatusPill",
      tag: "span",
      props: {},
      rect: { x: 0, y: 0, width: 10, height: 10 },
      label: "<StatusPill> src/components/StatusPill.tsx:16",
      text,
      nodeId,
    };
  }
  const one = (): SelectMessage => ({ type: "inspa:select", version: PROTOCOL_VERSION, ...pill("Paid", "p1") });
  /** What the overlay answers: every pill, the seed last, with `matching`. */
  function matched(n: number, total = n, scope: "line" | "component" = "line"): SelectMessage {
    const all = Array.from({ length: n }, (_, i) => pill(`Pill ${i}`, `p${i}`));
    return { type: "inspa:select", version: PROTOCOL_VERSION, ...all[n - 1]!, ...(n > 1 ? { multi: all } : {}), matching: { scope, total } };
  }
  const pressMatching = () => fireEvent.keyDown(window, { key: "a", ctrlKey: true, altKey: true });

  it("⌥⌘A asks for the source line, then (again) every instance of the component", async () => {
    const { sent } = await setup();
    pressMatching();
    expect(sent().some((m) => m.type === "inspa:select-matching")).toBe(false); // nothing selected
    post(one());
    pressMatching();
    expect(sent().at(-1)).toEqual({ type: "inspa:select-matching", version: PROTOCOL_VERSION, scope: "line" });
    post(matched(3));
    expect(screen.getByTestId("selection-chip").textContent).toContain("3 × <StatusPill>");
    expect(within(screen.getByTestId("selection-list")).getAllByRole("listitem")).toHaveLength(3);
    pressMatching();
    expect(sent().at(-1)).toMatchObject({ type: "inspa:select-matching", scope: "component" });
    post(matched(3, 3, "component"));
    pressMatching(); // a third time goes back to the source line
    expect(sent().at(-1)).toMatchObject({ type: "inspa:select-matching", scope: "line" });
    // ⌥ on a Mac keyboard types å; the overlay forwards it from inside the app too.
    post({ type: "inspa:key", version: PROTOCOL_VERSION, key: "å", meta: true, ctrl: false, shift: false, alt: true });
    expect(sent().filter((m) => m.type === "inspa:select-matching")).toHaveLength(4);
  });

  it("a prompt on the result is one edit that records how many elements it covered", async () => {
    const { api } = await setup();
    post(one());
    post(matched(12));
    const { matching: _m, ...again } = matched(12);
    post(again); // the same selection re-sent (e.g. for the Inspector) keeps the match
    expect(screen.getByTestId("selection-chip").textContent).toContain("12 × <StatusPill>");
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "rounder pills" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.selection.src).toBe(PILL);
    expect(req.selection.also).toBeUndefined(); // one source location: edited once
    expect(req.selection.count).toBe(12);
  });

  it("says when nothing else matches or the page has more than can be selected; a shift-click ends it", async () => {
    await setup();
    post(one());
    post(matched(1, 1));
    expect(screen.getByTestId("matching-note").textContent).toContain("No other elements from this source line");
    post(matched(20, 34, "component"));
    expect(screen.getByTestId("matching-note").textContent).toBe("Selected 20 of 34 instances of this component (at most 20 at once).");
    post(multiMsg()); // a shift-click afterwards: an ordinary multi-selection again
    expect(screen.queryByTestId("matching-note")).toBeNull();
    expect(screen.getByTestId("selection-chip").textContent).toContain("2 elements");
  });

  it("is in the command palette and the Layers panel", async () => {
    const { sent } = await setup();
    post({
      type: "inspa:tree",
      version: PROTOCOL_VERSION,
      nodes: [{ id: "p1", kind: "element", label: "span", component: "StatusPill", tag: "span", src: PILL, children: [] }],
      selected: null,
    });
    expect(screen.queryByTestId("layers-select-matching")).toBeNull();
    post(one());
    fireEvent.click(screen.getByTestId("layers-select-matching"));
    expect(sent().at(-1)).toMatchObject({ type: "inspa:select-matching", scope: "line" });
    post(matched(2));
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.change(screen.getByRole("combobox", { name: "Ask, find or run a command" }), { target: { value: "select matching" } });
    const opt = within(screen.getByTestId("command-palette")).getByRole("option", { selected: true });
    expect(opt.textContent).toContain("every instance of the component");
    expect(opt.querySelector("kbd")?.textContent).toMatch(/Ctrl\+Alt\+A|⌥⌘A/);
    fireEvent.click(opt);
    expect(sent().at(-1)).toMatchObject({ type: "inspa:select-matching", scope: "component" });
  });

  it("chip labels and History name the count and component", async () => {
    const { stepElements } = await import("./History.js");
    const { parseSession } = await import("./api.js");
    const parsed = parseSession({ id: "s", cur: 1, steps: [{ n: 1, kind: "prompt", src: PILL, count: 12, at: "" }, { n: 2, kind: "prompt", count: "9", at: "" }] });
    expect(parsed!.steps.map((st) => st.count)).toEqual([12, undefined]);
    expect(multiChipLabel(selectionsFromMessage(matched(4)), true)).toBe("4 × <StatusPill>");
    expect(stepElements({ src: PILL, component: "StatusPill", count: 12 })!.text).toBe("12 × StatusPill · src/components/StatusPill.tsx:16");
    expect(stepElements({ src: PILL, component: "StatusPill", count: 1 })!.text).toBe("StatusPill · src/components/StatusPill.tsx:16");
    expect(stepElements({ src: SAVE, component: "Button", also: [{ src: CANCEL, component: "Button" }], count: 2 })!.text).toBe(
      "Button · src/billing/InvoicesPage.tsx:33 +1 more",
    );
  });
});
