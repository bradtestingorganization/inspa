// Page audit fixes (#403) in the app: Snap all / Use <token> run one edit through the Inspector's
// Apply path (`POST /api/edit`, one session step), with the audit's elements as targets.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditResult, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type AuditElement } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

const TOKENS = [
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
  { name: "--space-4", value: "16px", file: "src/tokens.css" },
];

const ELEMENTS: AuditElement[] = [
  { src: "src/layout/PageHeader.tsx:14:9", component: "PageHeader", tag: "h1", count: 1, values: { "padding-top": "13px", "padding-right": "13px", "padding-bottom": "13px", "padding-left": "13px" } },
  { src: "src/ui/Button.tsx:20:5", usage: "src/billing/InvoicesPage.tsx:33:13", component: "Button", tag: "button", count: 4, values: { "padding-left": "15px" } },
  { src: "src/billing/Table.tsx:9:11", component: "Table", tag: "td", count: 3, values: { "margin-top": "60px" } },
];

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

function mockApi(edit: (req: EditRequest) => Promise<EditResult>): InspaApi & { edit: ReturnType<typeof vi.fn> } {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: ["src/tokens.css"], tokens: TOKENS })),
    edit: vi.fn(edit),
  };
}

async function openAudit(api: InspaApi) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: `${APP}/` });
  fireEvent.click(screen.getByTestId("audit-toggle"));
  const audit = await screen.findByTestId("page-audit");
  await act(async () => {});
  post({ type: "inspa:audit", version: PROTOCOL_VERSION, url: `${APP}/`, elements: ELEMENTS });
  await waitFor(() => expect(within(audit).getAllByTestId("audit-fix")).toHaveLength(3));
  return audit;
}

describe("page audit fixes in the app (#403)", () => {
  it("Snap all runs one edit with every ticked element, the shared component at its definition", async () => {
    let finish: (r: EditResult) => void = () => {};
    const api = mockApi(() => new Promise<EditResult>((r) => (finish = r)));
    const audit = await openAudit(api);
    // 60px is far from 16px (the top of the scale): unticked, labelled.
    const far = within(audit).getByRole("checkbox", { name: "Snap margin-top at src/billing/Table.tsx:9 to --space-4" }) as HTMLInputElement;
    expect(far.checked).toBe(false);
    expect(far.closest("[data-testid=audit-fix]")!.textContent).toContain("far from any token");
    expect(within(audit).getByTestId("audit-shared").textContent).toContain("<Button> component's styles");

    const snap = within(audit).getByTestId("audit-snap-all") as HTMLButtonElement;
    expect(snap.textContent).toBe("Snap all to nearest token (2)");
    fireEvent.click(snap);
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest & { selection: { src: string; also?: Array<{ src: string }>; scope?: string } };
    // Most-used first (the audit's order): the <Button> root, edited at its definition.
    expect(req.selection).toMatchObject({ src: "src/ui/Button.tsx:20:5", scope: "component" });
    expect(req.selection.also).toEqual([{ src: "src/layout/PageHeader.tsx:14:9", component: "PageHeader" }]);
    expect(req.prompt.split("\n")[0]).toBe("Snap 2 off-token values on 2 elements to the nearest token (page audit)");
    expect(req.prompt).toContain("<PageHeader> at src/layout/PageHeader.tsx:14:\n- padding: var(--space-3) (token --space-3)");
    expect(req.prompt).toContain("<Button> at src/ui/Button.tsx:20 (the <Button> component itself, every usage):\n- padding-left: var(--space-4) (token --space-4)");
    expect(req.prompt).not.toContain("margin-top");
    // While it runs, fixes are disabled.
    await waitFor(() => expect(snap.disabled).toBe(true));
    expect((within(audit).getAllByTestId("audit-use")[0] as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish({ ok: true, files: ["src/layout/PageHeader.tsx", "src/ui/Button.tsx"] }));
    await waitFor(() => expect(snap.disabled).toBe(false));
    // The hot reload re-runs the audit: the fixed findings are gone.
    post({ type: "inspa:audit", version: PROTOCOL_VERSION, url: `${APP}/`, elements: [ELEMENTS[2]!] });
    await waitFor(() => expect(within(audit).getAllByTestId("audit-finding")).toHaveLength(1));
    expect(within(audit).getByTestId("audit-finding").textContent).toContain("Table.tsx:9");
  });

  it("Use <token> fixes one value; a shared component's root is edited in the component scope", async () => {
    const api = mockApi(async () => ({ ok: true, files: ["src/ui/Button.tsx"] }));
    const audit = await openAudit(api);
    const button = within(audit)
      .getAllByTestId("audit-fix")
      .find((x) => x.textContent?.includes("padding-left"))!;
    fireEvent.click(within(button).getByTestId("audit-use"));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest & { selection: { src: string; usage?: string; scope?: string; also?: unknown } };
    expect(req.selection).toMatchObject({ src: "src/ui/Button.tsx:20:5", usage: "src/billing/InvoicesPage.tsx:33:13", scope: "component" });
    expect(req.selection.also).toBeUndefined();
    expect(req.prompt.split("\n")[0]).toBe("Use --space-4 for padding-left on <Button> (page audit)");
  });
});
