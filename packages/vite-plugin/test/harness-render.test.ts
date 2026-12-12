// @vitest-environment jsdom
/**
 * #1667: the component harness and the Library's single render run the generated module for real (React 19, jsdom).
 * A component that needs data only the app passes (Ledgerly's `<InvoiceTable invoices={…}>`) throws when rendered on
 * its own; its cell shows "needs props" and nothing reaches the console as a page error. An error caught by a boundary
 * that isn't the harness's own (the app's, in its wrapper) is still logged.
 */
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harnessModuleSource, singleModuleSource } from "../src/harness.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Invoice {
  id: string;
}
/** Like Ledgerly's InvoiceTable: reads `invoices` without a default. */
function InvoiceTable({ invoices }: { invoices: Invoice[] }) {
  return React.createElement(
    "table",
    null,
    React.createElement(
      "tbody",
      null,
      invoices.map((i) => React.createElement("tr", { key: i.id }, React.createElement("td", null, i.id))),
    ),
  );
}

/** An app wrapper with its own error boundary, standing in for the app's providers. */
class AppBoundary extends React.Component<{ children?: React.ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? React.createElement("p", { "data-testid": "app-boundary" }, "app caught it") : this.props.children;
  }
}

/** Run a generated module: its imports are swapped for the real React, the test's component module and wrapper. */
async function run(source: string, Mod: Record<string, unknown>, Wrapper?: React.ComponentType<{ children?: React.ReactNode }>) {
  const body = source
    .replace(/import\*as React from"react";import\{createRoot\}from"react-dom\/client";/, "")
    .replace(/import\{forcedCss\}from"[^"]+";/, "")
    .replace(/import\*as Mod from"[^"]+";/, "")
    .replace(/const Wrapper=\(\{children:e\}\)=>e;/, "");
  expect(body).not.toMatch(/\bimport\b/);
  const forcedCss = () => ({ css: "" });
  const W = Wrapper ?? (({ children }: { children?: React.ReactNode }) => children);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the module under test is generated code
  const fn = new Function("React", "createRoot", "forcedCss", "Mod", "Wrapper", body) as (...a: unknown[]) => void;
  await act(async () => {
    fn(React, createRoot, forcedCss, Mod, W);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

let errors: unknown[][];
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void errors.push(a));
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("a component that needs data the app passes (#1667)", () => {
  it("single render: shows needs props, logs nothing", async () => {
    await run(singleModuleSource({ name: "InvoiceTable", file: "src/billing/InvoiceTable.tsx", props: {}, styles: [] }), { InvoiceTable });
    const msg = document.querySelector('[data-testid="library-needs-props"]');
    expect(msg?.textContent).toContain("<InvoiceTable> needs props to render on its own");
    expect(errors).toEqual([]);
  });

  it("harness grid: the cell shows the error in place, logs nothing", async () => {
    await run(harnessModuleSource({ name: "InvoiceTable", file: "src/billing/InvoiceTable.tsx", cases: [{}], styles: [] }), { InvoiceTable });
    expect(document.querySelector(".ip-harness-error")?.textContent).toContain("Couldn't render with these props");
    expect(errors).toEqual([]);
  });

  it("still renders a component given its props", async () => {
    const WithData = () => React.createElement(InvoiceTable, { invoices: [{ id: "INV-1" }] });
    await run(singleModuleSource({ name: "WithData", file: "src/x.tsx", props: {}, styles: [] }), { WithData });
    expect(document.querySelector("td")?.textContent).toBe("INV-1");
    expect(errors).toEqual([]);
  });

  it("an error the app's own boundary catches is still logged", async () => {
    await run(singleModuleSource({ name: "InvoiceTable", file: "src/billing/InvoiceTable.tsx", props: {}, styles: [] }), { InvoiceTable }, ({ children }) =>
      React.createElement(AppBoundary, null, children),
    );
    expect(document.querySelector('[data-testid="app-boundary"]')).not.toBeNull();
    expect(errors.length).toBeGreaterThan(0);
  });
});
