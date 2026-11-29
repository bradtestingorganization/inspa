// The top bar's terminal button (QA note on #83): App hands TopBar `onActivity` and `activityOpen`; the bar shows a
// quiet "Terminal" button before Share that toggles the activity pane and is pressed while it is open. Pro only (#53):
// Simple hides it with the pane.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { depthStore } from "../modes/index.js";
import { TopBar, type TopBarProps } from "./TopBar.js";

afterEach(() => {
  cleanup();
  act(() => depthStore.set("pro"));
});

const props = (over: Partial<TopBarProps> = {}): TopBarProps => ({
  sessionName: "Tidy invoices",
  appUrl: "http://localhost:5173",
  componentView: false,
  route: "/",
  canBack: false,
  canForward: false,
  onBack: () => {},
  onForward: () => {},
  onPages: () => {},
  setup: null,
  history: { session: true, canUndo: false, canRedo: false, undoing: false, busy: false, onUndo: () => {}, onRedo: () => {} },
  boardReady: false,
  canHandoffSession: false,
  onHandOff: () => {},
  ...over,
});

describe("the top bar's terminal button", () => {
  it("toggles the activity pane and says whether it is open", () => {
    act(() => depthStore.set("pro"));
    const onActivity = vi.fn();
    const { rerender } = render(<TopBar {...props({ onActivity, activityOpen: false, share: <span data-testid="share" /> })} />);
    const button = screen.getByTestId("topbar-terminal");
    expect(button.textContent).toContain("Terminal");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.title).toMatch(/^Show the agent's activity \(.+`\)$/);
    // Before Share, as the master doc's top bar has it.
    expect(button.compareDocumentPosition(screen.getByTestId("share")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(button);
    expect(onActivity).toHaveBeenCalledTimes(1);

    rerender(<TopBar {...props({ onActivity, activityOpen: true })} />);
    expect(screen.getByTestId("topbar-terminal").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("topbar-terminal").title).toMatch(/^Hide the agent's activity/);
  });

  it("is not there without onActivity", () => {
    render(<TopBar {...props()} />);
    expect(screen.queryByTestId("topbar-terminal")).toBeNull();
  });

  it("goes in Simple with the terminal, and comes back in Pro", () => {
    act(() => depthStore.set("pro"));
    render(<TopBar {...props({ onActivity: () => {}, activityOpen: false })} />);
    expect(screen.getByTestId("topbar-terminal")).toBeTruthy();
    act(() => depthStore.set("simple"));
    expect(screen.queryByTestId("topbar-terminal")).toBeNull();
    act(() => depthStore.set("pro"));
    expect(screen.getByTestId("topbar-terminal")).toBeTruthy();
  });
});

// #149 (master doc › C04 Inspect): "Edited" after the breadcrumb, and Hand off with the session's change count.
describe("the top bar's Edited badge and Hand off count", () => {
  it("shows Edited after the breadcrumb only while the selection is edited", () => {
    const { rerender } = render(<TopBar {...props({ selectionLabel: "<StatusPill>", edited: false })} />);
    expect(screen.queryByTestId("edited-badge")).toBeNull();
    rerender(<TopBar {...props({ selectionLabel: "<StatusPill>", edited: true })} />);
    const badge = screen.getByTestId("edited-badge");
    expect(badge.textContent).toBe("Edited");
    expect(badge.title).toMatch(/^<StatusPill> has changes in this session/);
    // After the last crumb, inside "Where you are".
    expect(badge.closest("nav")?.getAttribute("aria-label")).toBe("Where you are");
    expect(screen.getByTestId("current-route").compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    rerender(<TopBar {...props({ selectionLabel: "<StatusPill>", edited: false })} />);
    expect(screen.queryByTestId("edited-badge")).toBeNull();
  });

  it("says how many changes Hand off sends", () => {
    render(<TopBar {...props({ changeCount: 1, canHandoffSession: true })} />);
    expect(screen.getByTestId("topbar-handoff").textContent).toBe("Hand off1");
    expect(screen.getByTestId("handoff-count").getAttribute("aria-label")).toBe("1 change");
  });
});

describe("the top bar's client crumb (#278)", () => {
  const crumbs = () => screen.getByRole("navigation", { name: "Where you are" }).textContent;

  it("puts the client in front of the project, in Simple and in Pro", () => {
    for (const depth of ["simple", "pro"] as const) {
      act(() => depthStore.set(depth));
      const { unmount } = render(<TopBar {...props({ project: "Ledgerly", client: "Acme", sessionName: "Invoices" })} />);
      expect(screen.getByTestId("client-name").textContent).toBe("Acme");
      expect(crumbs()).toMatch(/^Acme·Ledgerly\/Invoices/);
      unmount();
    }
  });

  it("is not there without a client", () => {
    render(<TopBar {...props({ project: "Ledgerly", sessionName: "Invoices" })} />);
    expect(screen.queryByTestId("client-name")).toBeNull();
    expect(crumbs()).toMatch(/^Ledgerly\/Invoices/);
  });
});
