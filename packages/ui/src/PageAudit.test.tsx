import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageAudit } from "./PageAudit.js";
import type { FixBatch } from "./pageAuditModel.js";
import { PROTOCOL_VERSION, type AuditElement, type UiToOverlayMessage } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const TOKENS = [
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--color-surface", value: "#ffffff", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
];

function audit(elements: AuditElement[], origin = APP) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:audit", version: PROTOCOL_VERSION, url: `${APP}/`, elements }, origin }));
  });
}

function setup(onFix?: (b: FixBatch) => boolean) {
  const sent: UiToOverlayMessage[] = [];
  const onPick = vi.fn();
  const onClose = vi.fn();
  const loadTokens = () => Promise.resolve({ tokens: TOKENS });
  const utils = render(
    <PageAudit appOrigin={APP} send={(m) => sent.push(m)} loadTokens={loadTokens} onPick={onPick} onClose={onClose} {...(onFix ? { onFix } : {})} />,
  );
  return { sent, onPick, onClose, ...utils };
}

describe("PageAudit (#351)", () => {
  it("asks the overlay, lists findings by kind with file:line and counts, and selects one on click", async () => {
    const { sent, onPick, unmount } = setup();
    expect(sent).toContainEqual({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    await waitFor(() => expect(screen.getByTestId("audit-summary").textContent).toBe("Auditing this page…"));
    audit([
      { src: "src/Table.tsx:9:11", component: "Table", tag: "td", count: 20, values: { "padding-left": "10px" } },
      { src: "src/App.tsx:4:7", component: "App", tag: "h1", count: 1, values: { color: "rgb(255, 0, 0)", "padding-top": "8px" } },
      { src: "src/App.tsx:5:7", component: "App", tag: "p", count: 1, values: { color: "rgb(14, 15, 18)" } },
    ]);
    // A message from another origin is ignored.
    audit([], "http://evil.test");
    await waitFor(() => expect(screen.getByTestId("audit-summary").textContent).toBe("2 off-system values in 2 components"));
    const colour = screen.getByRole("region", { name: "Off-token colour" });
    const row = within(colour).getByTestId("audit-finding");
    expect(row.textContent).toContain("color: rgb(255, 0, 0)");
    expect(row.textContent).toContain("→ --color-ink");
    expect(row.textContent).toContain("src/App.tsx:4");
    const spacing = within(screen.getByRole("region", { name: "Off-token spacing" })).getByTestId("audit-finding");
    expect(spacing.textContent).toContain("padding-left: 10px");
    expect(spacing.textContent).toContain("--space-2 (2px off)");
    expect(spacing.textContent).toContain("×20");

    fireEvent.mouseEnter(row);
    expect(sent.at(-1)).toMatchObject({ type: "inspa:highlight", src: "src/App.tsx:4:7" });
    fireEvent.click(row);
    expect(sent.at(-1)).toEqual({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: "src/App.tsx:4:7" });
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ src: "src/App.tsx:4:7", kind: "color" }));

    unmount();
    expect(sent).toContainEqual({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false });
    expect(sent.at(-1)).toMatchObject({ type: "inspa:highlight", src: null });
  });

  it("shows the clean state, and asks again when the frame reloads or navigates", async () => {
    const { sent } = setup();
    await act(async () => {});
    audit([{ src: "src/App.tsx:1:1", component: "App", tag: "div", count: 1, values: { color: "rgb(14, 15, 18)", "margin-left": "auto" } }]);
    await waitFor(() => expect(screen.getByTestId("audit-summary").textContent).toBe("Everything on this page uses your tokens"));
    expect(screen.queryAllByTestId("audit-finding")).toHaveLength(0);
    const asks = () => sent.filter((m) => m.type === "inspa:get-audit" && m.on).length;
    const before = asks();
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:route", version: PROTOCOL_VERSION, url: `${APP}/x` }, origin: APP }));
    });
    expect(asks()).toBe(before + 1);
  });

  it("leaves out values marked as intentional in the code, and says how many (#1376)", async () => {
    const sent: UiToOverlayMessage[] = [];
    const listIntentional = vi.fn(async () => ({ "src/Table.tsx:9:11": ["spacing"], "src/App.tsx:4:7": ["radius"] }));
    render(<PageAudit appOrigin={APP} send={(m) => sent.push(m)} loadTokens={() => Promise.resolve({ tokens: TOKENS })} listIntentional={listIntentional} onClose={() => {}} />);
    await act(async () => {});
    audit([
      { src: "src/Table.tsx:9:11", component: "Table", tag: "td", count: 20, values: { "padding-left": "10px" } },
      { src: "src/App.tsx:4:7", component: "App", tag: "h1", count: 1, values: { color: "rgb(255, 0, 0)" } },
    ]);
    await waitFor(() => expect(listIntentional).toHaveBeenCalledWith(["src/App.tsx:4:7", "src/Table.tsx:9:11"], expect.arrayContaining([expect.objectContaining({ src: "src/Table.tsx:9:11", kind: "spacing" })])));
    // The spacing is marked; the colour is not (only its radius would be).
    await waitFor(() => expect(screen.getByTestId("audit-summary").textContent).toBe("1 off-system value in 1 component"));
    expect(screen.queryByRole("region", { name: "Off-token spacing" })).toBeNull();
    expect(screen.getByRole("region", { name: "Off-token colour" })).toBeTruthy();
    expect(screen.getByTestId("audit-intentional").textContent).toBe("1 value marked as intentional in the code is not listed.");
  });

  it("closes", () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Close audit" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("is view only without onFix", async () => {
    setup();
    await act(async () => {});
    audit([{ src: "src/App.tsx:4:7", component: "App", tag: "h1", count: 1, values: { "padding-top": "13px" } }]);
    await waitFor(() => expect(screen.getAllByTestId("audit-finding")).toHaveLength(1));
    expect(screen.queryByTestId("audit-use")).toBeNull();
    expect(screen.queryByTestId("audit-snap-all")).toBeNull();
  });

  it("Use <token> fixes one value; Snap all applies the ticked ones; far values start unticked (#403)", async () => {
    const onFix = vi.fn((_b: FixBatch) => true);
    setup(onFix);
    await act(async () => {});
    audit([
      { src: "src/App.tsx:4:7", component: "App", tag: "h1", count: 1, values: { "padding-top": "13px", color: "rgb(14, 15, 20)" } },
      { src: "src/Table.tsx:9:11", component: "Table", tag: "td", count: 3, values: { "padding-left": "40px" } },
      { src: "src/Button.tsx:5:5", usage: "src/App.tsx:8:3", component: "Button", tag: "button", count: 2, values: { "padding-top": "11px" } },
      { src: "src/Hint.tsx:3:5", component: "Hint", tag: "p", count: 1, values: {}, contrast: { color: "rgb(200, 200, 200)", backgrounds: ["rgb(255, 255, 255)"], fontSize: "14px", fontWeight: "400" } },
    ]);
    await waitFor(() => expect(screen.getAllByTestId("audit-fix").length).toBe(5));
    // Far from any token: unticked and labelled.
    const far = screen.getByRole("checkbox", { name: "Snap padding-left at src/Table.tsx:9 to --space-3" });
    expect((far as HTMLInputElement).checked).toBe(false);
    expect(far.closest("[data-testid=audit-fix]")!.textContent).toContain("far from any token");
    expect((screen.getByRole("checkbox", { name: "Snap padding-top at src/App.tsx:4 to --space-3" }) as HTMLInputElement).checked).toBe(true);
    // A shared component's root: the fix edits the component.
    expect(screen.getByTestId("audit-shared").textContent).toContain("<Button> component's styles: fixes edit the component (affects every usage)");
    // Contrast: Use its suggestion, but no checkbox (not part of Snap all).
    const contrast = within(screen.getByRole("region", { name: "Text contrast below AA" }));
    expect(contrast.queryByRole("checkbox")).toBeNull();
    fireEvent.click(contrast.getByTestId("audit-use"));
    await waitFor(() => expect(onFix).toHaveBeenCalledTimes(1));
    expect(onFix.mock.calls[0]![0]).toMatchObject({ count: 1, groups: [{ src: "src/Hint.tsx:3:5", changes: [{ prop: "color", value: "var(--color-ink)" }] }] });

    const snap = screen.getByTestId("audit-snap-all");
    expect(snap.textContent).toBe("Snap all to nearest token (3)");
    // Untick the colour, tick the far one.
    fireEvent.click(screen.getByRole("checkbox", { name: "Snap color at src/App.tsx:4 to --color-ink" }));
    fireEvent.click(far);
    expect(snap.textContent).toBe("Snap all to nearest token (3)");
    fireEvent.click(snap);
    await waitFor(() => expect(onFix).toHaveBeenCalledTimes(2));
    const batch = onFix.mock.calls[1]![0];
    expect(batch.groups.map((g) => [g.src, g.shared, g.changes.map((c) => `${c.prop} ${c.token}`)]).sort()).toEqual([
      ["src/App.tsx:4:7", false, ["padding-top --space-3"]],
      ["src/Button.tsx:5:5", true, ["padding-top --space-3"]],
      ["src/Table.tsx:9:11", false, ["padding-left --space-3"]],
    ]);
  });

  it("disables fixes while an edit runs", async () => {
    const sent: UiToOverlayMessage[] = [];
    render(<PageAudit appOrigin={APP} send={(m) => sent.push(m)} loadTokens={() => Promise.resolve({ tokens: TOKENS })} onFix={() => true} busy onClose={() => {}} />);
    await act(async () => {});
    audit([{ src: "src/App.tsx:4:7", component: "App", tag: "h1", count: 1, values: { "padding-top": "13px" } }]);
    await waitFor(() => expect((screen.getByTestId("audit-snap-all") as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByTestId("audit-use") as HTMLButtonElement).disabled).toBe(true);
  });
});
