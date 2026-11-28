/** Instance props in the UI (#212): select a call site → props panel → change a prop → no agent, one step. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import type { CatalogDetail } from "./components.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const DEF = "src/components/Button.tsx:10:10";
const USE = "src/billing/InvoicesPage.tsx:32:13";

const detail: CatalogDetail = {
  name: "Button",
  file: "src/components/Button.tsx",
  line: 8,
  folder: "src/components",
  shared: true,
  props: [{ name: "variant", type: `"primary" | "secondary"`, optional: true, values: ["primary", "secondary"], default: "primary" }],
  extends: ["ButtonHTMLAttributes<HTMLButtonElement>"],
  uses: 2,
  callSites: [
    { tag: "Button", file: "src/billing/InvoicesPage.tsx", line: 32, column: 13, src: USE, props: [], spreads: [], text: `<Button variant="secondary">` },
    { tag: "Button", file: "src/billing/InvoicesPage.tsx", line: 33, column: 13, src: "src/billing/InvoicesPage.tsx:33:13", props: [], spreads: [], text: "<Button>" },
  ],
};

function fromApp(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}

async function setup() {
  let variant = "secondary";
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    undo: vi.fn(async () => ({ files: [] })),
    usages: vi.fn(async () => 2),
    getComponent: vi.fn(async () => detail),
    readProps: vi.fn(async (src: string) => ({ tag: "Button", props: [{ name: "variant", kind: "string" as const, value: variant, line: 32 }], spreads: [], src })),
    editProp: vi.fn(async (req: { value: { kind: string; value?: unknown } }) => {
      variant = String(req.value.value);
      return {
        file: "src/billing/InvoicesPage.tsx",
        src: USE,
        files: ["src/billing/InvoicesPage.tsx"],
        message: `<Button> variant: "secondary" → "${variant}"`,
        step: 1,
      };
    }),
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  fromApp({
    type: "inspa:select",
    src: DEF,
    source: { file: "src/components/Button.tsx", line: 10, column: 10 },
    component: "Button",
    usage: USE,
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<Button> src/components/Button.tsx:10",
    text: "Export",
  });
  openPanel("Inspector");
  await act(async () => {});
  return api;
}

describe("instance props (#212)", () => {
  it("changing a select rewrites the attribute through editProp, with no agent", async () => {
    const api = await setup();
    const select = (await screen.findByTestId("prop-variant")).querySelector("select")!;
    expect(select.value).toBe("secondary");
    fireEvent.change(select, { target: { value: "primary" } });
    await act(async () => {});
    expect(api.editProp).toHaveBeenCalledWith({ src: USE, name: "variant", value: { kind: "string", value: "primary" }, expect: "secondary" });
    expect(api.edit).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('<Button> variant: "secondary" → "primary"');
    // The panel re-reads the call site after the edit.
    expect(api.readProps.mock.calls.length).toBeGreaterThan(1);
    expect((screen.getByTestId("prop-variant").querySelector("select") as HTMLSelectElement).value).toBe("primary");
  });

  it("the component scope shows its usages instead, and opens the isolated view", async () => {
    await setup();
    fireEvent.click(screen.getByLabelText(/The .*Button.* component/));
    await act(async () => {});
    expect(screen.queryByTestId("instance-props")).toBeNull();
    const usages = await screen.findByTestId("component-usages");
    expect(usages.textContent).toContain(`<Button variant="secondary">`);
    expect(usages.querySelector('[aria-current="true"]')!.textContent).toContain("InvoicesPage.tsx:32");
    fireEvent.click(screen.getByTestId("usages-view"));
    await act(async () => {});
    expect(screen.getByTestId("component-view-bar").textContent).toContain("<Button>");
  });
});
