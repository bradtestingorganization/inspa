import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageAssetList } from "./api.js";
import { mockOverlayCommand } from "./commands.js";
import { MockBar, MockLayer, useMockOverlay } from "./MockOverlay.js";
import { type MockState, newMock, nudge } from "./mockOverlayModel.js";
import { CanvasToolbar } from "./Workspace.js";

afterEach(cleanup);

const MOCK: MockState = newMock({ src: "data:image/png;base64,AAAA", name: "home.png", from: "upload" });
const LIST: ImageAssetList = { folder: "src/assets", kind: "bundled", truncated: false, assets: [{ path: "src/assets/mock.png", name: "mock.png", bytes: 10 }] };

function bar(mock: MockState | null, extra: Partial<Parameters<typeof MockBar>[0]> = {}) {
  const onPick = vi.fn();
  const onChange = vi.fn();
  const onClose = vi.fn();
  render(<MockBar mock={mock} route="/settings" onPick={onPick} onChange={onChange} onClose={onClose} {...extra} />);
  return { onPick, onChange, onClose };
}

describe("MockBar", () => {
  it("offers upload, paste/drop and the repo's images when there is no mock for the route", async () => {
    const listImages = vi.fn(() => Promise.resolve(LIST));
    const { onPick } = bar(null, { listImages, imageUrl: (p) => `/img?path=${p}` });
    expect(screen.getByTestId("mock-bar").textContent).toContain("Mock for /settings: paste, drop or");
    const select = await screen.findByLabelText("Mock from the assets folder");
    fireEvent.change(select, { target: { value: "src/assets/mock.png" } });
    expect(onPick).toHaveBeenCalledWith(newMock({ src: "/img?path=src/assets/mock.png", name: "mock.png", from: "repo" }));
  });

  it("reads an uploaded image in the browser and refuses non-images", async () => {
    const { onPick } = bar(null);
    const input = screen.getByTestId("mock-file");
    fireEvent.change(input, { target: { files: [new File(["x"], "notes.txt", { type: "text/plain" })] } });
    expect((await screen.findByRole("alert")).textContent).toContain("notes.txt: pick a PNG");
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([137, 80, 78, 71])], "home.png", { type: "image/png" })] } });
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    const picked = onPick.mock.calls[0]![0] as MockState;
    expect(picked).toMatchObject({ opacity: 50, x: 0, y: 0, image: { name: "home.png", from: "upload" } });
    expect(picked.image.src).toMatch(/^data:image\/png;base64,/);
  });

  it("nudges with arrows (Shift = 10px) while its controls have focus, not in the slider", () => {
    const { onChange } = bar(MOCK);
    const reset = screen.getByTestId("mock-reset");
    fireEvent.keyDown(reset, { key: "ArrowRight" });
    fireEvent.keyDown(reset, { key: "ArrowDown", shiftKey: true });
    expect(onChange).toHaveBeenCalledTimes(2);
    const apply = (s: MockState) => onChange.mock.calls.reduce((acc, [f]) => (f as (m: MockState) => MockState)(acc), s);
    expect(apply(MOCK)).toMatchObject({ x: 1, y: 10 });
    fireEvent.keyDown(screen.getByTestId("mock-opacity"), { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("shows opacity, Difference, Reset and the offset", () => {
    const { onChange } = bar({ ...MOCK, x: 3, y: -2 });
    expect(screen.getByTestId("mock-offset").textContent).toContain("x 3, y −2");
    fireEvent.change(screen.getByLabelText("Mock opacity"), { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "Difference" }));
    fireEvent.click(screen.getByTestId("mock-reset"));
    const [op, diff, reset] = onChange.mock.calls.map(([f]) => (f as (m: MockState) => MockState)({ ...MOCK, x: 3, y: -2 }));
    expect(op!.opacity).toBe(80);
    expect(diff!.difference).toBe(true);
    expect(reset).toMatchObject({ x: 0, y: 0, opacity: 50 });
  });
});

describe("MockLayer", () => {
  it("draws the image over the frame with no pointer events, opacity and blend", () => {
    render(<MockLayer mock={{ ...nudge(MOCK, "ArrowLeft", true), difference: true }} frameStyle={{ width: "1280px", height: "100%" }} sessionWindow={() => null} sessionOrigin={null} />);
    const layer = screen.getByTestId("mock-layer");
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(layer.style.opacity).toBe("0.5");
    expect(layer.style.mixBlendMode).toBe("difference");
    expect(layer.style.width).toBe("1280px");
    expect(screen.getByTestId("mock-img").style.transform).toBe("translate(-10px, 0px)");
  });
});

describe("useMockOverlay", () => {
  it("is off by default, remembers a mock per route and turns off when Breakpoints takes the canvas", () => {
    const { result, rerender } = renderHook(({ route, bp }) => useMockOverlay(route, { breakpoints: bp, compare: false, componentView: false }), {
      initialProps: { route: "/", bp: false },
    });
    expect(result.current.on).toBe(false);
    act(() => result.current.toggle(true));
    act(() => result.current.set(MOCK));
    expect(result.current.mock?.image.name).toBe("home.png");
    rerender({ route: "/settings", bp: false });
    expect(result.current.mock).toBeNull();
    rerender({ route: "/", bp: false });
    expect(result.current.mock?.image.name).toBe("home.png");
    rerender({ route: "/", bp: true });
    expect(result.current.on).toBe(false);
    expect(result.current.blocked).toMatch(/Breakpoints/);
    act(() => result.current.toggle(true));
    expect(result.current.on).toBe(false);
  });
});

describe("toolbar and ⌘K", () => {
  it("the toggle is disabled with the reason when blocked", () => {
    const onMock = vi.fn();
    render(<CanvasToolbar viewport="fit" onViewport={() => {}} zoom={100} onZoom={() => {}} modes={null} onMock={onMock} mockBlocked="Turn Breakpoints off to overlay a mock" />);
    const t = screen.getByTestId("mock-overlay-toggle");
    expect((t as HTMLButtonElement).disabled).toBe(true);
    expect(t.getAttribute("title")).toBe("Turn Breakpoints off to overlay a mock");
  });

  it("has a palette command", () => {
    const toggle = vi.fn();
    const c = mockOverlayCommand({ on: false, enabled: true, toggle });
    expect(c).toMatchObject({ id: "mock-overlay", group: "Canvas", disabled: false });
    c.run();
    expect(toggle).toHaveBeenCalled();
    expect(mockOverlayCommand({ on: true, enabled: true, toggle }).title).toBe("Hide the mock overlay");
  });
});
