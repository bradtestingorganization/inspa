// The new editor's inspector field (#547, master doc › E09 Inspector IN-13) under jsdom: its states (rest, off-token,
// Mixed), ↑ ↓ token to token with the preview on the same input, ⇧ by 10 px, ↵ commits, Esc reverts, a typed name
// completes, scrubbing the label, ⌥-click for the picker, and a failed write springing back with a note.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Field, MIXED, type FieldValue, type Token } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";

const SPACE: Token[] = [
  { name: "space-1", value: "0.25rem" },
  { name: "space-2", value: "0.5rem" },
  { name: "space-3", value: "0.75rem" },
];
const at = (name: string): FieldValue => ({ token: SPACE.find((t) => t.name === name)! });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom has no PointerEvent: a MouseEvent of the pointer's type, with its id, is what React's handlers read.
function pointer(el: Element, type: string, init: MouseEventInit & { pointerId?: number } = {}) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, "pointerId", { value: init.pointerId ?? 1 });
  act(() => void el.dispatchEvent(e));
}

function mount(value: FieldValue, extra: Partial<Parameters<typeof Field>[0]> = {}) {
  const onPreview = vi.fn();
  const onCommit = vi.fn<(v: FieldValue) => boolean | void | Promise<boolean | void>>();
  const onRevert = vi.fn();
  const onPick = vi.fn();
  render(
    <Field
      label="X"
      name="Padding X"
      value={value}
      tokens={SPACE}
      onPreview={onPreview}
      onCommit={onCommit}
      onRevert={onRevert}
      onPick={onPick}
      testId="f"
      {...extra}
    />,
  );
  const input = screen.getByLabelText("Padding X") as HTMLInputElement;
  return { input, field: screen.getByTestId("f"), onPreview, onCommit, onRevert, onPick };
}

describe("IN-13 Field", () => {
  it("shows a token at rest, an off-token value in amber, and Mixed", () => {
    const { input, field } = mount(at("space-2"));
    expect(input.value).toBe("space-2");
    expect(field.className).toContain("v-f");
    expect(field.dataset.state).toBe("token");
    cleanup();
    const off = mount({ raw: "13px" });
    expect(off.field.className).toContain("v-f--warn");
    expect(off.field.textContent).toContain("off-token");
    cleanup();
    const mixed = mount(MIXED);
    expect(mixed.field.className).toContain("v-f--mixed");
    expect(mixed.input.placeholder).toBe("Mixed");
  });

  it("↑ steps to the next token and previews it at once; ↵ commits", () => {
    const { input, onPreview, onCommit } = mount(at("space-2"));
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(onPreview).toHaveBeenLastCalledWith(at("space-3"));
    expect(input.value).toBe("space-3");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith(at("space-3"));
  });

  it("⇧↑ steps by 10 px", () => {
    const { input, onPreview } = mount(at("space-2"));
    fireEvent.keyDown(input, { key: "ArrowUp", shiftKey: true });
    expect(onPreview).toHaveBeenLastCalledWith({ raw: "18px" });
  });

  it("Esc mid-edit reverts and writes nothing", () => {
    const { input, onCommit, onRevert } = mount(at("space-2"));
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("space-2");
    expect(onRevert).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("a typed token name completes, and ↵ writes it", () => {
    const { input, onPreview, onCommit } = mount({ raw: "13px" });
    fireEvent.change(input, { target: { value: "space-1" } });
    fireEvent.change(input, { target: { value: "space-" } });
    expect(input.value).toBe("space-1");
    expect(onPreview).toHaveBeenLastCalledWith(at("space-1"));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCommit).toHaveBeenLastCalledWith(at("space-1"));
  });

  // V3-07 › Scrub (T-INS-04, 1 Dec, over E09's 1 px per 2 px): dragging steps token to token, one per 12 px; ⌥ drags px.
  it("dragging the label scrubs token to token and commits on release", () => {
    const { field, onPreview, onCommit } = mount(at("space-2"));
    const label = field.querySelector(".k")!;
    pointer(label, "pointerdown", { clientX: 100 });
    pointer(label, "pointermove", { clientX: 112 });
    expect(onPreview).toHaveBeenLastCalledWith(at("space-3"));
    pointer(label, "pointerup", { clientX: 112 });
    expect(onCommit).toHaveBeenCalledWith(at("space-3"));
  });

  it("⌥ while dragging scrubs raw px, 1 px for every 2 px", () => {
    const { field, onPreview } = mount(at("space-2"));
    const label = field.querySelector(".k")!;
    pointer(label, "pointerdown", { clientX: 100 });
    pointer(label, "pointermove", { clientX: 110, altKey: true });
    expect(onPreview).toHaveBeenLastCalledWith({ raw: "13px" });
  });

  it("⌥-click opens the token picker", () => {
    const { field, onPick } = mount(at("space-2"));
    pointer(field, "pointerdown", { altKey: true });
    expect(onPick).toHaveBeenCalled();
  });

  it("a failed write springs back with a note", async () => {
    const { input, onRevert } = mount(at("space-2"), { onCommit: () => Promise.reject(new Error("no")) });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
    });
    expect(input.value).toBe("space-2");
    expect(onRevert).toHaveBeenCalled();
    expect(screen.getByTestId("f-note").textContent).toMatch(/back as it was/);
    expect(screen.getByTestId("f").hasAttribute("data-spring")).toBe(true);
  });

  it("a blur while the write is out doesn't write it again", async () => {
    let done: (ok: boolean) => void = () => {};
    const onCommit = vi.fn(() => new Promise<boolean>((r) => (done = r)));
    const { input } = mount(at("space-2"), { onCommit });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
    await act(async () => done(true));
  });
});
