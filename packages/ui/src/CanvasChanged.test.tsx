// Before and after on the canvas home (#1369, step 5): the Changed chip on a screen the session
// changed, and hold B over it for its before shot.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Canvas } from "./Canvas.js";
import { type BeforeShot, beforeShots } from "./CanvasChanged.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { ViewScope } from "./stores/viewStore.js";

afterEach(cleanup);

const DOC: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
  ],
};

function Harness({ before }: { before?: Record<string, BeforeShot> }) {
  const [doc, setDoc] = useState(DOC);
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas appUrl="http://localhost:5173/" doc={doc} onChange={setDoc} routes={[]} onOpen={() => undefined} changedRoutes={["/invoices"]} {...(before ? { beforeShots: before } : {})} />
    </ViewScope>
  );
}

const screenEl = (id: string) => document.querySelector(`[data-testid="canvas-screen"][data-screen="${id}"]`) as HTMLElement;

describe("the before shot of each changed page", () => {
  const step = (n: number, route: string) => ({ n, kind: "prompt", route, at: "" });
  const shots = {
    steps: [
      { n: 1, before: { page: "/shots/1-before.png" }, conditions: { width: 1440, height: 900 } },
      { n: 2, before: { page: "/shots/2-before.png" } },
      { n: 3, before: { skipped: "no screenshot browser" } },
      { n: 4, before: { page: "/shots/4-before.png" } },
    ],
  };

  it("is the before shot of the first change made on the page, up to the current step", () => {
    const session = { cur: 3, steps: [step(1, "/invoices?state=empty"), step(2, "/invoices"), step(3, "/settings"), step(4, "/help")] };
    expect(beforeShots(session, shots)).toEqual({ "/invoices": { step: 1, src: "/shots/1-before.png", width: 1440 } });
    // An undone step doesn't count; a step without a shot leaves its page to the next change on it.
    expect(beforeShots({ ...session, cur: 4, steps: [...session.steps, step(4, "/settings")].filter((s) => s.route !== "/help") }, shots)["/settings"]).toEqual({ step: 4, src: "/shots/4-before.png" });
    expect(beforeShots(null, shots)).toEqual({});
    expect(beforeShots(session, null)).toEqual({});
  });
});

describe("the Changed chip and hold B (#1369)", () => {
  const before = { "/invoices": { step: 1, src: "http://ui/shots/1-before.png", width: 1280 } };

  it("a screen changed in this session shows a Changed chip; the others don't", () => {
    render(<Harness before={before} />);
    const chips = screen.getAllByTestId("canvas-changed-chip");
    expect(chips).toHaveLength(1);
    expect(screenEl("s1").contains(chips[0]!)).toBe(true);
    expect(chips[0]!.textContent).toBe("Changed");
    expect(chips[0]!.getAttribute("title")).toContain("Hold \\");
  });

  it("holding B over the changed screen shows its before shot, laid over it; releasing brings the live screen back", () => {
    render(<Harness before={before} />);
    expect(screen.queryByTestId("canvas-peek")).toBeNull();
    fireEvent.pointerMove(screenEl("s1").querySelector(".ip-screen-shield")!);
    fireEvent.keyDown(window, { key: "\\" });
    const peek = screen.getByTestId("canvas-peek");
    expect(peek.getAttribute("data-screen-id")).toBe("s1");
    expect([peek.style.left, peek.style.top, peek.style.width, peek.style.height]).toEqual(["0px", "0px", "1280px", "800px"]);
    expect((peek.querySelector("img") as HTMLImageElement).src).toBe("http://ui/shots/1-before.png");
    expect(peek.textContent).toBe("Before");
    // Nothing else changed: no selection, no screen moved.
    expect(document.querySelectorAll('[data-testid="canvas-screen"][data-selected]')).toHaveLength(0);
    fireEvent.keyUp(window, { key: "\\" });
    expect(screen.queryByTestId("canvas-peek")).toBeNull();
  });

  it("B does nothing over a screen that wasn't changed, while typing, or without a before shot", () => {
    const { unmount } = render(<Harness before={before} />);
    fireEvent.pointerMove(screenEl("s2").querySelector(".ip-screen-shield")!);
    fireEvent.keyDown(window, { key: "\\" });
    expect(screen.queryByTestId("canvas-peek")).toBeNull();
    fireEvent.pointerMove(screenEl("s1").querySelector(".ip-screen-shield")!);
    fireEvent.keyDown(window, { key: "\\", ctrlKey: true });
    expect(screen.queryByTestId("canvas-peek")).toBeNull();
    unmount();
    // No shot for the page (no screenshot browser): the chip is there, the peek is not.
    render(<Harness before={{}} />);
    expect(screen.getByTestId("canvas-changed-chip").getAttribute("title")).toBe("Changed in this session");
    fireEvent.pointerMove(screenEl("s1").querySelector(".ip-screen-shield")!);
    fireEvent.keyDown(window, { key: "\\" });
    expect(screen.queryByTestId("canvas-peek")).toBeNull();
  });

  it("says so when the shot was taken at another width", () => {
    render(<Harness before={{ "/invoices": { step: 2, src: "http://ui/b.png", width: 1440 } }} />);
    fireEvent.pointerMove(screenEl("s1").querySelector(".ip-screen-shield")!);
    fireEvent.keyDown(window, { key: "\\" });
    expect(screen.getByTestId("canvas-peek").textContent).toBe("Before · shot at 1440 wide");
  });
});
