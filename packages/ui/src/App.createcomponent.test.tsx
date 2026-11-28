/** Create component from selection (#408): the chip's button / ⌘K open a name dialog; one direct edit. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InspaApi } from "./api.js";
import { App } from "./App.js";
import { createComponentCommand } from "./commands.js";
import { componentNameError, suggestComponentName } from "./CreateComponent.js";
import { PROTOCOL_VERSION } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const SRC = "src/billing/InvoiceTable.tsx:31:13";

function fromApp(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}

function select() {
  fromApp({
    type: "inspa:select",
    src: SRC,
    source: { file: "src/billing/InvoiceTable.tsx", line: 31, column: 13 },
    component: "InvoiceTable",
    tag: "td",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<InvoiceTable> src/billing/InvoiceTable.tsx:31",
    text: "Paid",
  });
}

async function setup(createComponent: InspaApi["createComponent"]) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    undo: vi.fn(async () => ({ files: [] })),
    createComponent: vi.fn(createComponent!),
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return api;
}

describe("create component (#408)", () => {
  it("names the component and creates it as one direct edit", async () => {
    const api = await setup(async (req) => ({
      file: "src/billing/InvoiceTable.tsx",
      componentFile: "src/components/StatusCell.tsx",
      src: SRC,
      files: ["src/billing/InvoiceTable.tsx", "src/components/StatusCell.tsx"],
      message: `Create component <${req.name}> from <td>`,
      step: 1,
    }));
    select();
    fireEvent.click(await screen.findByRole("button", { name: "Create component…" }));
    const dialog = await screen.findByTestId("create-component");
    const input = screen.getByLabelText("Component name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "status cell" } });
    expect(screen.getByTestId("create-component-error").textContent).toMatch(/PascalCase/);
    fireEvent.change(input, { target: { value: "StatusCell" } });
    fireEvent.submit(dialog);
    await act(async () => {});
    expect(api.createComponent).toHaveBeenCalledWith({ src: SRC, name: "StatusCell" });
    expect(screen.queryByTestId("create-component")).toBeNull();
    expect((await screen.findAllByText("Create component <StatusCell> from <td>")).length).toBeGreaterThan(0);
  });

  it("keeps the dialog open with the server's refusal", async () => {
    await setup(async () => {
      throw new ApiError("<td> has a handler that closes over setOpen from useState(…). Nothing was changed.", 422, "unsafe");
    });
    select();
    fireEvent.click(await screen.findByRole("button", { name: "Create component…" }));
    fireEvent.submit(await screen.findByTestId("create-component"));
    await act(async () => {});
    expect(screen.getByTestId("create-component-error").textContent).toMatch(/closes over setOpen/);
  });
});

describe("create component helpers", () => {
  it("validates names and suggests a free one", () => {
    expect(componentNameError("", [])).toMatch(/Enter/);
    expect(componentNameError("statusCell", [])).toMatch(/PascalCase/);
    expect(componentNameError("Button", ["Button"])).toMatch(/already exists/);
    expect(componentNameError("StatusCell", ["Button"])).toBeNull();
    expect(suggestComponentName("<td>", [])).toBe("TdBlock");
    expect(suggestComponentName("<InvoiceRow>", ["InvoiceRow"])).toBe("InvoiceRow2");
  });

  it("the palette command is disabled without a selection", () => {
    const open = vi.fn();
    expect(createComponentCommand({ label: null, enabled: true, open }).disabled).toBe(true);
    const cmd = createComponentCommand({ label: "<td>", enabled: true, open });
    expect(cmd).toMatchObject({ title: "Create component from <td>…", disabled: false, group: "Selection" });
  });
});
