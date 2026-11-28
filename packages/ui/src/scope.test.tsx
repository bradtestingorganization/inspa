/** #118: choose "this instance" vs "the component (N uses)" for a shared component. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, InspaApi } from "./api.js";
import { App } from "./App.js";
import { editTarget, PROTOCOL_VERSION, shortLocation, usesLabel, type SelectMessage } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const DEF = "src/components/Button.tsx:10:10";
const USE = "src/billing/InvoicesPage.tsx:33:13";

function buttonMsg(over: Partial<SelectMessage> = {}): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: DEF,
    source: { file: "src/components/Button.tsx", line: 10, column: 10 },
    component: "Button",
    usage: USE,
    tag: "button",
    props: { children: "New invoice" },
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<Button> src/components/Button.tsx:10",
    text: "New invoice",
    ...over,
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

function mockApi(uses = 4) {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (_req: EditRequest) => ({ ok: true })),
    usages: vi.fn(async (_c: string) => uses),
  } satisfies InspaApi;
}

async function renderApp(api: InspaApi) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
}

const radio = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLInputElement;

async function apply(prompt = "make it green") {
  fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: prompt } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
  });
}

describe("protocol helpers", () => {
  it("editTarget points src at the call site for 'instance' and keeps the definition", () => {
    const sel = { ...buttonMsg() } as Parameters<typeof editTarget>[0];
    const t = editTarget(sel, "instance", 4);
    expect(t.src).toBe(USE);
    expect(t.source).toEqual({ file: "src/billing/InvoicesPage.tsx", line: 33, column: 13 });
    expect(t).toMatchObject({ scope: "instance", definition: DEF, uses: 4, component: "Button" });
    expect(editTarget(sel, "component", 4)).toMatchObject({ src: DEF, scope: "component", uses: 4, usage: USE });
  });

  it("editTarget leaves a plain element (no usage) unchanged", () => {
    const sel = { ...buttonMsg(), usage: undefined } as Parameters<typeof editTarget>[0];
    expect(editTarget(sel, "instance", 3)).toBe(sel);
  });

  it("formats locations and use counts", () => {
    expect(shortLocation(USE)).toBe("InvoicesPage.tsx:33");
    expect(usesLabel(4)).toBe("shared component, affects 4 uses");
    expect(usesLabel(1)).toBe("affects 1 use");
    expect(usesLabel(undefined)).toBe("");
  });
});

describe("scope choice in the UI", () => {
  it("shows both locations and the use count, defaulting to this instance", async () => {
    const api = mockApi(4);
    await renderApp(api);
    post(buttonMsg());
    await act(async () => {});
    expect(api.usages).toHaveBeenCalledWith("Button");
    expect(radio(/this instance \(InvoicesPage\.tsx:33\)/i).checked).toBe(true);
    const comp = radio(/<Button> component/);
    expect(comp.checked).toBe(false);
    expect(screen.getByTestId("scope-choice").textContent).toContain("shared component, affects 4 uses");
    expect(screen.getByTestId("selection-chip").textContent).toContain("<Button> src/billing/InvoicesPage.tsx:33");
  });

  it("Apply with 'this instance' sends the call site; with 'component' sends the definition", async () => {
    const api = mockApi(4);
    await renderApp(api);
    post(buttonMsg());
    await act(async () => {});
    await apply();
    const first = api.edit.mock.calls[0]![0].selection;
    expect(first).toMatchObject({ src: USE, scope: "instance", definition: DEF, uses: 4 });

    // A prompt moves to Changes; the scope is on the Design tab (Ink v8).
    fireEvent.click(screen.getByRole("tab", { name: "Design" }));
    fireEvent.click(radio(/<Button> component/));
    expect(screen.getByTestId("selection-chip").textContent).toContain("<Button> src/components/Button.tsx:10");
    await apply();
    const second = api.edit.mock.calls[1]![0].selection;
    expect(second).toMatchObject({ src: DEF, scope: "component", uses: 4 });
  });

  it("resets to 'this instance' on a new selection", async () => {
    const api = mockApi(2);
    await renderApp(api);
    post(buttonMsg());
    await act(async () => {});
    fireEvent.click(radio(/<Button> component/));
    post(buttonMsg({ usage: "src/billing/InvoicesPage.tsx:32:13" }));
    await act(async () => {});
    expect(radio(/this instance \(InvoicesPage\.tsx:32\)/i).checked).toBe(true);
  });

  it("shows no choice for a plain element", async () => {
    const api = mockApi();
    await renderApp(api);
    post(buttonMsg({ usage: undefined, component: "InvoicesPage", src: "src/billing/InvoicesPage.tsx:20:5" }));
    await act(async () => {});
    expect(screen.queryByTestId("scope-choice")).toBeNull();
    expect(api.usages).not.toHaveBeenCalled();
  });

  it("still offers the choice when the count is unavailable", async () => {
    const api = { ...mockApi(), usages: vi.fn(async () => Promise.reject(new Error("404"))) };
    await renderApp(api);
    post(buttonMsg());
    await act(async () => {});
    expect(radio(/this instance/i).checked).toBe(true);
    expect(screen.getByTestId("scope-choice").textContent).not.toContain("affects");
  });
});
