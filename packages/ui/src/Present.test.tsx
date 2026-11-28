import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Screen } from "./canvasModel.js";
import { Present, screenNotes } from "./Present.js";

afterEach(cleanup);

const screens: Screen[] = [
  { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Home" },
  { id: "b", route: "/settings", viewport: "phone", x: 0, y: 0, w: 390, h: 844, theme: "dark", dataState: "loading" },
];
const notes = [
  { id: "n1", n: 1, src: "src/App.tsx:3:1", route: "/", text: "Start here" },
  { id: "n2", n: 2, src: "src/Settings.tsx:3:1", route: "/settings?tab=x", text: "Mention the toggle" },
];

describe("Present (#331)", () => {
  it("shows the screen's presenter notes on N, only for its own page", () => {
    expect(screenNotes(notes, screens[1]!).map((n) => n.id)).toEqual(["n2"]);
    render(<Present name="Checkout" screens={screens} appUrl="http://app.test/" notes={notes} onExit={vi.fn()} />);
    expect(screen.queryByTestId("present-notes")).toBeNull();
    fireEvent.keyDown(window, { key: "n" });
    expect(screen.getByTestId("present-notes").textContent).toContain("Start here");
    expect(screen.getByTestId("present-notes").textContent).not.toContain("Mention the toggle");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("present-notes").textContent).toContain("Mention the toggle");
    // The second screen's data state is in its URL.
    expect(screen.getByTestId("present-frame").getAttribute("src")).toBe("http://app.test/settings?__inspa_requests=loading&__inspa_present=1");
  });

  it("tells each loaded frame to present and forces its theme; keys forwarded from the frame work; Esc exits", () => {
    const onExit = vi.fn();
    render(<Present name="Checkout" screens={screens} appUrl="http://app.test/" start={1} onExit={onExit} />);
    const frame = screen.getByTestId("present-frame") as HTMLIFrameElement;
    const win = frame.contentWindow!;
    const sent: unknown[] = [];
    vi.spyOn(win, "postMessage").mockImplementation((m: unknown) => void sent.push(m));
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready", version: 1, url: "http://app.test/settings" }, source: win }));
    });
    expect(sent).toEqual(
      expect.arrayContaining([
        { type: "inspa:present", version: 1, on: true },
        { type: "inspa:force-theme", version: 1, theme: "dark" },
      ]),
    );
    // Nothing that edits is ever sent.
    expect(sent.map((m) => (m as { type: string }).type).filter((t) => !["inspa:present", "inspa:hello", "inspa:force-theme"].includes(t))).toEqual([]);
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:key", version: 1, key: "ArrowLeft", meta: false, ctrl: false, shift: false, alt: false }, source: win }));
    });
    expect(screen.getByTestId("present-indicator").textContent).toBe("1 / 2 · Home");
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:key", version: 1, key: "Escape", meta: false, ctrl: false, shift: false, alt: false }, source: (screen.getByTestId("present-frame") as HTMLIFrameElement).contentWindow }));
    });
    expect(onExit).toHaveBeenCalled();
  });

  it("an empty flow says so", () => {
    render(<Present name="Empty" screens={[]} appUrl="http://app.test/" onExit={vi.fn()} />);
    expect(screen.getByTestId("present").textContent).toContain("no screens yet");
    expect(screen.getByTestId("present-indicator").textContent).toBe("0 / 0");
  });
});
