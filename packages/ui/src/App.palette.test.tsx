/** Command palette and keyboard shortcuts (#270), and the omnibar it became (#1357). */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditOptions, EditRequest, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import type { VariantsClient } from "./variantsApi.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const FILE = "src/billing/InvoiceTable.tsx";

async function setup(over: Partial<InspaApi> = {}, variantsClient?: VariantsClient) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (_req: EditRequest, _opts?: EditOptions) => ({ ok: true, message: "ok", files: [] as string[] })),
    getComponents: vi.fn(async () => [
      { name: "InvoiceTable", file: "src/billing/InvoiceTable.tsx", line: 1, folder: "src/billing", shared: false, props: [], extends: [], uses: 1 },
    ]),
    ...over,
  } satisfies InspaApi;
  render(<App api={api} search="" {...(variantsClient ? { variantsClient } : {})} />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return api;
}

function post(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}
const select = (line = 14) =>
  post({
    type: "inspa:select",
    src: `${FILE}:${line}:7`,
    source: { file: FILE, line, column: 7 },
    component: "InvoiceTable",
    tag: "th",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: `<InvoiceTable> ${FILE}:${line}`,
    text: "Customer",
  });
const layer = (id: string, label: string, src: string, children: unknown[] = []) => ({ id, kind: "element", label, component: "", tag: "div", src, children });
/** The page's layers: an `<App>` root with the invoices heading and the table's Customer header in it. */
const tree = () =>
  post({
    type: "inspa:tree",
    nodes: [
      {
        ...layer("n1", "App", "src/App.tsx:5:3", [layer("n2", 'h1 "Invoices"', "src/billing/InvoicesPage.tsx:12:7"), layer("n3", 'th "Customer"', `${FILE}:14:7`)]),
        kind: "component",
        component: "App",
        usage: "src/main.tsx:9:5",
      },
    ],
    selected: null,
  });

const pal = () => within(screen.getByTestId("command-palette"));
const field = () => pal().getByRole("combobox", { name: "Ask, find or run a command" }) as HTMLInputElement;
const open = () => fireEvent.keyDown(window, { key: "k", ctrlKey: true });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
/** The highlighted row: what Enter runs. */
const highlighted = () => pal().getByRole("option", { selected: true });
const rows = () => pal().getAllByRole("option");
const chips = () => within(pal().getByTestId("omnibar-chips")).getAllByRole("button").map((b) => b.textContent);
const zoom = () => screen.getByTestId("zoom-value").textContent;
const viewport = () => screen.getByTestId("frame-box").getAttribute("data-viewport");
/** Every request `api.edit` got (it is always a mock here). */
const edits = (api: { edit: unknown }) => (api.edit as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as EditRequest);

describe("command palette", () => {
  it("opens with Ctrl+K, filters, and runs a command with Enter", async () => {
    await setup();
    open();
    expect(document.activeElement).toBe(field());
    type("phone");
    expect(highlighted().textContent).toContain("Phone viewport");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(viewport()).toBe("phone");
  });

  it("shows shortcuts next to actions and lists catalog components", async () => {
    await setup();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await act(async () => {});
    const undo = rows().find((o) => o.textContent?.startsWith("Undo"))!;
    expect(undo.querySelector("kbd")?.textContent).toMatch(/Ctrl\+Z|⌘Z/);
    type("invoicetable");
    expect(highlighted().textContent).toContain("Open component InvoiceTable");
  });

  it("lists Wrap in stack, disabled with a reason until 2+ siblings are selected (#367)", async () => {
    await setup();
    open();
    type("wrap in stack");
    const wrap = highlighted();
    expect(wrap.textContent).toContain("Wrap in stack");
    expect(wrap.getAttribute("aria-disabled")).toBe("true");
    expect(wrap.textContent).toMatch(/can't wrap|2 or more siblings/);
    expect(wrap.querySelector("kbd")?.textContent).toMatch(/Shift\+A|⇧A/);
  });

  it("Esc closes it", async () => {
    await setup();
    open();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
  });

  it("Esc returns focus to where it was (#953)", async () => {
    await setup();
    const zoomIn = screen.getByRole("button", { name: "Zoom in" });
    zoomIn.focus();
    fireEvent.keyDown(zoomIn, { key: "k", ctrlKey: true });
    expect(document.activeElement).toBe(field());
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(document.activeElement).toBe(zoomIn);
  });
});

describe("the omnibar (#1357)", () => {
  it("`/` opens it when no field has focus, and types a slash when one does", async () => {
    await setup();
    select();
    const composer = screen.getByLabelText("Describe the change");
    fireEvent.keyDown(composer, { key: "/" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(field());
    // Inside it, `/` is a character again.
    fireEvent.keyDown(field(), { key: "/" });
    expect(screen.getByTestId("command-palette")).toBeTruthy();
  });

  it("shows the breadcrumb as chips; Backspace in the empty field, or a click, removes the last one", async () => {
    await setup();
    select();
    open();
    // The same three parts as the top bar: session / screen / element.
    expect(screen.getByTestId("session-name").textContent).toBe("Untitled session");
    expect(chips()).toEqual(["Untitled session", "/", "<InvoiceTable>InvoiceTable.tsx:14"]);
    expect(screen.getByTestId("command-palette").dataset.level).toBe("element");
    expect(field().placeholder).toBe("Describe the change…");

    // Backspace with text in the field edits the text.
    type("x");
    fireEvent.keyDown(field(), { key: "Backspace" });
    expect(chips()).toHaveLength(3);
    type("");
    fireEvent.keyDown(field(), { key: "Backspace" });
    expect(chips()).toEqual(["Untitled session", "/"]);
    expect(field().placeholder).toBe("Describe a change to /…");
    fireEvent.click(within(pal().getByTestId("omnibar-chips")).getAllByRole("button").at(-1)!);
    expect(chips()).toEqual(["Untitled session"]);
    expect(screen.getByTestId("command-palette").dataset.level).toBe("session");
    expect(field().placeholder).toBe("Describe a new screen, or a change to every screen…");
    // The session stays.
    fireEvent.keyDown(field(), { key: "Backspace" });
    expect(chips()).toEqual(["Untitled session"]);
    expect(document.activeElement).toBe(field());
  });

  it("row 1 is always Ask the agent and row 2 is always Create a ticket, which opens the draft (#1359)", async () => {
    await setup();
    select();
    open();
    for (const typed of ["", "undo", "zzqqxx"]) {
      type(typed);
      expect(rows()[0]!.textContent).toMatch(/^Ask the agent/);
      expect(rows()[1]!.textContent).toContain("Create a ticket from this selection…");
      expect(rows()[1]!.getAttribute("aria-disabled")).toBeNull();
      expect(rows()[1]!.querySelector("kbd")?.textContent).toBe("T");
    }
    type("make it pop");
    expect(rows()[0]!.textContent).toContain('Ask the agent: "make it pop"');
    expect(rows()[0]!.querySelector("kbd")?.textContent).toMatch(/Tab|⇥/);
    // Running the ticket row closes the omnibar and opens the draft, titled with the omnibar's text.
    fireEvent.click(rows()[1]!);
    expect(screen.queryByTestId("command-palette")).toBeNull();
    const draft = within(await screen.findByTestId("ticket-draft"));
    expect((draft.getByLabelText("Ticket title") as HTMLInputElement).value).toBe("make it pop");
    expect(draft.getByTestId("ticket-facts").textContent).toMatch(/Element/);
  });

  it("lists Commands, then Find; with an empty input, recent prompts and recipes", async () => {
    const api = await setup({ getRecipes: vi.fn(async () => [{ name: "Tighten", prompt: "less padding" }]) });
    select();
    tree();
    // One prompt in the session, so there is something recent.
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "make the header bold" } });
    await act(async () => fireEvent.keyDown(screen.getByLabelText("Describe the change"), { key: "Enter", ctrlKey: true }));
    await act(async () => {});
    expect(edits(api)).toHaveLength(1);

    open();
    await act(async () => {});
    const recent = pal().getByTestId("omnibar-section-recent");
    expect(recent.textContent).toBe("Recent");
    expect(recent.nextElementSibling!.textContent).toContain("make the header bold");
    expect(rows().some((r) => r.textContent?.includes("Recipe: Tighten"))).toBe(true);
    expect(pal().getByTestId("omnibar-section-commands").textContent).toBe("Commands");
    expect(pal().queryByTestId("omnibar-section-find")).toBeNull();
    // A recent prompt goes back in the field, ready for Tab.
    fireEvent.click(recent.nextElementSibling!);
    expect(field().value).toBe("make the header bold");
    expect(pal().queryByTestId("omnibar-section-recent")).toBeNull();

    // Typed: commands first, then Find with a layer, a screen and a component.
    type("invoice");
    const order = [...screen.getByTestId("command-palette").querySelectorAll("[data-testid^=omnibar-section-]")].map((h) => h.textContent);
    expect(order.at(-1)).toBe("Find");
    const find = rows().filter((r) => r.previousElementSibling && pal().getByTestId("omnibar-section-find").compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING);
    const text = find.map((r) => r.textContent).join("\n");
    expect(text).toContain('h1 "Invoices"');
    expect(text).toContain("Open component InvoiceTable");
  });

  it("finds a layer and a token; Enter goes to it", async () => {
    await setup({ getTokens: vi.fn(async () => ({ tokens: [{ name: "--color-brand", value: "#2b59ff", file: "src/tokens.css" }], files: ["src/tokens.css"] })) } as Partial<InspaApi>);
    tree();
    const frame = (screen.getByTitle("Your app") as HTMLIFrameElement).contentWindow!;
    const sent = vi.spyOn(frame, "postMessage");
    open();
    await act(async () => {});
    type("customer");
    expect(highlighted().textContent).toContain('th "Customer"');
    expect(highlighted().textContent).toContain("InvoiceTable.tsx:14");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(sent.mock.calls.map((c) => c[0])).toContainEqual({ type: "inspa:select-node", version: PROTOCOL_VERSION, id: "n3" });

    open();
    await act(async () => {});
    type("color-brand");
    expect(highlighted().textContent).toContain("--color-brand");
    expect(highlighted().textContent).toContain("Tokens");
  });

  it("prefixes narrow the list: > commands only, @ components and tokens only", async () => {
    await setup({ getTokens: vi.fn(async () => ({ tokens: [{ name: "--invoice-gap", value: "8px", file: "src/tokens.css" }], files: ["src/tokens.css"] })) } as Partial<InspaApi>);
    tree();
    open();
    await act(async () => {});
    const groups = () => rows().slice(2).map((r) => r.querySelector(".ip-palette-group")?.textContent);
    type("invoice");
    expect(new Set(groups())).toEqual(new Set(["Layers", "Components", "Tokens"]));
    type("@invoice");
    expect(new Set(groups())).toEqual(new Set(["Components", "Tokens"]));
    type(">invoice");
    expect(rows()).toHaveLength(2);
    type(">undo");
    expect(highlighted().textContent).toMatch(/^Undo/);
    expect(pal().queryByTestId("omnibar-section-find")).toBeNull();
    type("@zzqq");
    expect(highlighted().textContent).toMatch(/^Ask the agent/);
  });

  it("Enter runs the highlighted row: the best match, or Ask the agent when nothing matches", async () => {
    const api = await setup();
    select();
    open();
    type("make the customer header stand out");
    expect(rows()).toHaveLength(2);
    expect(highlighted().textContent).toContain('Ask the agent: "make the customer header stand out"');
    await act(async () => fireEvent.keyDown(field(), { key: "Enter" }));
    await act(async () => {});
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(edits(api)).toHaveLength(1);
    expect(edits(api)[0]).toMatchObject({ prompt: "make the customer header stand out", selection: { src: `${FILE}:14:7`, component: "InvoiceTable" } });
  });

  it("Tab always asks, even when a command is highlighted, and sends what the composer sends", async () => {
    const api = await setup();
    select();
    // The composer first, for the request to compare with.
    const composer = screen.getByLabelText("Describe the change") as HTMLInputElement;
    fireEvent.change(composer, { target: { value: "undo the bold" } });
    await act(async () => fireEvent.keyDown(composer, { key: "Enter", ctrlKey: true }));
    await act(async () => {});
    open();
    type("undo the bold");
    type("undo");
    expect(highlighted().textContent).toMatch(/^Undo/);
    type("undo the bold");
    await act(async () => fireEvent.keyDown(field(), { key: "Tab" }));
    await act(async () => {});
    expect(screen.queryByTestId("command-palette")).toBeNull();
    const [fromComposer, fromOmnibar] = edits(api);
    expect(fromOmnibar!.prompt).toBe("undo the bold");
    expect(fromOmnibar!.selection).toEqual(fromComposer!.selection);
    // Both are entries of the same thread, and the composer's own draft was not touched.
    const entries = screen.getAllByTestId("thread-entry").map((e) => within(e).getByTestId("thread-prompt").textContent);
    expect(entries).toEqual(["undo the bold", "undo the bold"]);
    expect(composer.value).toBe("");
  });

  it("Tab with nothing typed is the browser's Tab", async () => {
    const api = await setup();
    select();
    open();
    const ev = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    field().dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(edits(api)).toHaveLength(0);
    expect(screen.getByTestId("command-palette")).toBeTruthy();
  });

  it("asking while an edit runs queues it, as the composer does (#733)", async () => {
    const waiting: Array<() => void> = [];
    const api = await setup({
      edit: vi.fn(async (req: EditRequest, opts: EditOptions = {}) => {
        opts.onEvent?.({ type: "thread", id: `t${waiting.length + 1}` });
        await new Promise<void>((ok) => waiting.push(ok));
        return { ok: true, message: `did ${req.prompt}`, files: [FILE] };
      }),
    });
    select(14);
    open();
    type("first change");
    await act(async () => fireEvent.keyDown(field(), { key: "Tab" }));
    expect(edits(api)).toHaveLength(1);

    select(15);
    open();
    type("second change");
    await act(async () => fireEvent.keyDown(field(), { key: "Tab" }));
    expect(edits(api)).toHaveLength(1);
    const queued = screen.getByTestId("queued-entry");
    expect(within(queued).getByTestId("queued-prompt").textContent).toBe("second change");
    expect(queued.textContent).toContain(`${FILE}:15`);

    await act(async () => waiting.shift()!());
    await act(async () => {});
    expect(edits(api)).toHaveLength(2);
    expect(edits(api)[1]).toMatchObject({ prompt: "second change", selection: { src: `${FILE}:15:7` } });
    await act(async () => waiting.shift()!());
    await act(async () => {});
  });

  it("Cmd/Ctrl+Enter asks for 3 options", async () => {
    const create = vi.fn(async (_req: unknown) => new Promise<never>(() => {}));
    const variantsClient = { create } as unknown as VariantsClient;
    const api = await setup({}, variantsClient);
    select();
    open();
    type("try a few header styles");
    await act(async () => fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true }));
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0]).toMatchObject({ prompt: "try a few header styles", n: 3, selection: { src: `${FILE}:14:7` } });
    expect(edits(api)).toHaveLength(0);
  });

  it("with the element chip removed, asking is about the screen: the page's outermost layer", async () => {
    const api = await setup();
    select();
    tree();
    open();
    fireEvent.keyDown(field(), { key: "Backspace" });
    expect(screen.getByTestId("command-palette").dataset.level).toBe("screen");
    type("tighten the whole page");
    // Options need one element.
    fireEvent.keyDown(field(), { key: "Enter", metaKey: true });
    expect(pal().getByTestId("omnibar-note").textContent).toBe("Options need one selected element");
    await act(async () => fireEvent.keyDown(field(), { key: "Tab" }));
    await act(async () => {});
    expect(edits(api)).toHaveLength(1);
    expect(edits(api)[0]).toMatchObject({ prompt: "tighten the whole page", selection: { src: "src/App.tsx:5:3", component: "App", scope: "component" } });
  });

  it("says why it can't ask: nothing loaded at screen level, and the whole session", async () => {
    const api = await setup();
    open();
    // No selection: the chips stop at the screen, and the page's layers haven't arrived.
    expect(chips()).toEqual(["Untitled session", "/"]);
    type("zzqq change");
    expect(rows()[0]!.getAttribute("aria-disabled")).toBe("true");
    expect(rows()[0]!.textContent).toContain("The page is still loading");
    fireEvent.keyDown(field(), { key: "Tab" });
    expect(screen.getByTestId("command-palette")).toBeTruthy();
    type("");
    fireEvent.keyDown(field(), { key: "Backspace" });
    type("zzqq change");
    expect(rows()[0]!.textContent).toContain("Not available for the whole session yet");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(pal().getByTestId("omnibar-note").textContent).toBe("Not available for the whole session yet");
    expect(edits(api)).toHaveLength(0);
  });
});

describe("shortcuts", () => {
  it("zoom and viewport keys", async () => {
    await setup();
    fireEvent.keyDown(window, { key: "=", ctrlKey: true });
    expect(zoom()).toBe("125%");
    fireEvent.keyDown(window, { key: "-", ctrlKey: true });
    fireEvent.keyDown(window, { key: "-", ctrlKey: true });
    expect(zoom()).toBe("75%");
    fireEvent.keyDown(window, { key: "0", ctrlKey: true });
    expect(zoom()).toBe("100%");
    fireEvent.keyDown(window, { key: "2" });
    expect(viewport()).toBe("tablet");
    fireEvent.keyDown(window, { key: "3" });
    expect(viewport()).toBe("phone");
    fireEvent.keyDown(window, { key: "1" });
    expect(viewport()).toBe("desktop");
  });

  it("don't fire while typing in a field", async () => {
    await setup();
    const field = screen.getByLabelText("Describe the change");
    fireEvent.keyDown(field, { key: "2" });
    fireEvent.keyDown(field, { key: "=", ctrlKey: true });
    expect(viewport()).toBe("fit");
    expect(zoom()).toBe("100%");
    // ⌘K still opens the palette from a field.
    fireEvent.keyDown(field, { key: "k", ctrlKey: true });
    expect(screen.getByTestId("command-palette")).toBeTruthy();
  });

  it("? opens the cheat sheet", async () => {
    await setup();
    fireEvent.keyDown(window, { key: "?", shiftKey: true });
    const sheet = screen.getByTestId("cheat-sheet");
    expect(sheet.textContent).toContain("Command palette");
    expect(sheet.textContent).toContain("Send the prompt");
  });

  it("runs shortcuts the app's overlay forwards from inside the iframe", async () => {
    await setup();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: APP,
          data: { type: "inspa:key", version: PROTOCOL_VERSION, key: "3", meta: false, ctrl: false, shift: false, alt: false },
        }),
      );
    });
    expect(viewport()).toBe("phone");
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: APP,
          data: { type: "inspa:key", version: PROTOCOL_VERSION, key: "k", meta: true, ctrl: false, shift: false, alt: false },
        }),
      );
    });
    expect(screen.getByTestId("command-palette")).toBeTruthy();
  });
});
