/** Canvas home (#1378): "Only screens this session changed" dims the other screens; the session name opens Sessions. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import { defaultDoc, type WorkspaceDoc } from "./canvasModel.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { changedRoutesOf, routePath, screenChanged, urlPath } from "./sessionScreens.js";
import { ViewScope } from "./stores/viewStore.js";

afterEach(cleanup);

function doc(): WorkspaceDoc {
  const base = defaultDoc();
  const first = base.screens[0]!;
  return {
    ...base,
    screens: [
      { ...first, id: "a", route: "/invoices?state=empty", x: 0 },
      { ...first, id: "b", route: "/settings", x: 2000 },
      { ...first, id: "c", route: "/", x: 4000 },
    ],
  };
}

function canvas(props: { changedRoutes?: string[]; onSessions?: () => void } = {}) {
  render(
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas appUrl="http://localhost:5173/" doc={doc()} onChange={vi.fn()} routes={[]} onOpen={vi.fn()} sessionName="Billing polish" {...props} />
    </ViewScope>,
  );
}
const dimmedScreens = () =>
  screen
    .getAllByTestId("canvas-screen")
    .filter((el) => el.hasAttribute("data-dim"))
    .map((el) => el.getAttribute("data-route"));
/**
 * Frames start a few at a time (the load queue, ./canvasLoad.ts: half the machine's cores, at least 2), and the next
 * ones start as those load. jsdom never loads a frame, so say each started one loaded until every screen has one.
 */
function loadFrames() {
  const loaded = new Set<HTMLIFrameElement>();
  for (;;) {
    const fresh = [...document.querySelectorAll("iframe")].filter((f) => !loaded.has(f));
    if (!fresh.length) return;
    for (const f of fresh) {
      loaded.add(f);
      fireEvent.load(f);
    }
  }
}

describe("Only screens this session changed", () => {
  it("is off at first; on, it dims the screens the session didn't change (a query is the same page)", () => {
    canvas({ changedRoutes: ["/invoices"] });
    const box = screen.getByRole("checkbox", { name: "Only screens this session changed" }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(dimmedScreens()).toEqual([]);

    fireEvent.click(box);
    expect(dimmedScreens()).toEqual(["/settings", "/"]);
    // Every screen is still on the canvas, and in the outline: dimmed, not hidden.
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(3);
    const rows = screen.getByRole("list", { name: "Screens on the canvas" }).querySelectorAll("button.ip-outline-row");
    expect([...rows].map((r) => r.hasAttribute("data-dim"))).toEqual([false, true, true]);

    fireEvent.click(box);
    expect(dimmedScreens()).toEqual([]);
  });

  it("a screen whose app redirected to a changed page is not dimmed (the frame says where it landed)", () => {
    canvas({ changedRoutes: ["/invoices"] });
    fireEvent.click(screen.getByRole("checkbox", { name: "Only screens this session changed" }));
    expect(dimmedScreens()).toEqual(["/settings", "/"]);
    // The `/` screen's live frame reports that the app took it to /invoices.
    const root = screen.getAllByTestId("canvas-screen").find((el) => el.getAttribute("data-route") === "/")!;
    loadFrames();
    const frame = root.querySelector("iframe");
    expect(frame?.contentWindow).toBeTruthy();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: { type: "inspa:route", version: PROTOCOL_VERSION, url: "http://localhost:5173/invoices" }, source: frame!.contentWindow }),
      );
    });
    expect(dimmedScreens()).toEqual(["/settings"]);
  });

  it("a session with no changes yet dims every screen when the filter is on", () => {
    canvas({ changedRoutes: [] });
    fireEvent.click(screen.getByRole("checkbox", { name: "Only screens this session changed" }));
    expect(dimmedScreens()).toHaveLength(3);
  });

  it("there is no filter without a session", () => {
    canvas();
    expect(screen.queryByTestId("canvas-only-changed")).toBeNull();
  });
});

describe("the session name on the canvas home", () => {
  it("is plain text without the Sessions view, and a button that opens it with it", () => {
    canvas();
    expect(screen.getByTestId("canvas-crumb").tagName).toBe("STRONG");
    cleanup();
    const onSessions = vi.fn();
    canvas({ onSessions });
    fireEvent.click(screen.getByRole("button", { name: "Billing polish" }));
    expect(onSessions).toHaveBeenCalledTimes(1);
  });
});

describe("sessionScreens", () => {
  it("routePath drops the query and rejects anything that isn't an app path", () => {
    expect(routePath("/invoices?state=empty#x")).toBe("/invoices");
    expect(routePath("/")).toBe("/");
    expect(routePath("invoices")).toBeNull();
    expect(routePath(undefined)).toBeNull();
  });
  it("changedRoutesOf lists the pages of the steps up to the current one, once each", () => {
    const steps = [
      { n: 0, kind: "manual", at: "", route: "/start" },
      { n: 1, kind: "prompt", at: "", route: "/invoices?state=empty" },
      { n: 2, kind: "prompt", at: "", route: "/invoices" },
      { n: 3, kind: "tokens", at: "" },
      { n: 4, kind: "prompt", at: "", route: "/settings" },
    ];
    expect(changedRoutesOf({ cur: 3, steps })).toEqual(["/invoices"]);
    expect(changedRoutesOf({ cur: 4, steps })).toEqual(["/invoices", "/settings"]);
    expect(changedRoutesOf(null)).toEqual([]);
  });
  it("screenChanged matches a screen by its page, or by the page its frame landed on (a redirect)", () => {
    expect(screenChanged("/invoices?state=error", ["/invoices"])).toBe(true);
    expect(screenChanged("/invoices/12", ["/invoices"])).toBe(false);
    expect(screenChanged("/", ["/invoices"])).toBe(false);
    expect(screenChanged("/", ["/invoices"], "/invoices")).toBe(true);
    expect(screenChanged("/", ["/invoices"], "/settings")).toBe(false);
    expect(urlPath("http://localhost:5173/invoices?x=1")).toBe("/invoices");
    expect(urlPath("not a url")).toBeNull();
    expect(urlPath(undefined)).toBeNull();
  });
});
