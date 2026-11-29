// The composer mounted in the new editor (#609, master doc › E10 Composer): ⌘K focuses it and Esc collapses it with
// the draft kept; the selected frame rides in as a chip and ↵ sends one prompt with the mode and ×3; two selected
// frames send two; ⇧Tab cycles the mode only while the input has focus; /make and ⌘P; no agent says how to connect.
import {
  Editor,
  createDocStore,
  createSessionStore,
  createViewStore,
  registerCommand,
  type ComposerPrompt,
  type EditorCommands,
  type Frame,
} from "@inspa/editor";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => cleanup());

const frame = (id: string, name: string, route: string, x: number): Frame => ({ id, name, route, x, y: 0, w: 1280, h: 800, src: null });
const FRAMES = [frame("s1", "Dashboard", "/", 0), frame("s2", "Invoices", "/invoices", 1440)];

function mount(commands: EditorCommands & { prompt?: (p: ComposerPrompt) => void } = {}) {
  const session = createSessionStore({ project: "Ledgerly", app: { state: "running", url: "http://localhost:5173" } });
  const view = createViewStore({ reducedMotion: true, depth: "pro" });
  const doc = createDocStore({ frames: FRAMES, arrows: [], loaded: true });
  render(<Editor session={session} view={view} doc={doc} commands={commands} />);
  return { view };
}

const input = () => screen.getByTestId("composer-input") as HTMLTextAreaElement;
const press = (key: string, init: KeyboardEventInit = {}, target: Element = input()) =>
  act(() => {
    fireEvent.keyDown(target, { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, ...init });
  });
const type = (text: string) => act(() => void fireEvent.change(input(), { target: { value: text } }));

describe("the composer", () => {
  it("⌘K from the canvas focuses it and opens it; Esc collapses it and keeps the draft (AC1)", () => {
    mount({ prompt: vi.fn() });
    expect(screen.getByTestId("composer").hasAttribute("data-open")).toBe(false);
    press("k", { metaKey: true, code: "KeyK" }, document.body);
    expect(document.activeElement).toBe(input());
    expect(screen.getByTestId("composer").hasAttribute("data-open")).toBe(true);
    type("Make overdue rows louder");
    press("Escape");
    expect(document.activeElement).not.toBe(input());
    expect(screen.getByTestId("composer").hasAttribute("data-open")).toBe(false);
    expect(input().value).toBe("Make overdue rows louder");
  });

  it("the selected frame is a chip, the placeholder names it, and ↵ sends one prompt with mode and ×3 (AC2, AC6)", async () => {
    const prompt = vi.fn();
    const { view } = mount({ prompt });
    act(() => view.getState().select("s2"));
    expect(screen.getByTestId("composer-target").textContent).toBe("Invoices");
    expect(input().placeholder).toBe("Describe a change to Invoices");
    act(() => input().focus());
    expect(screen.getByTestId("composer-x3").getAttribute("aria-pressed")).toBe("false");
    type("Make overdue rows louder");
    await act(async () => void fireEvent.keyDown(input(), { key: "Enter" }));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(prompt).toHaveBeenCalledWith({ text: "Make overdue rows louder", target: { frameId: "s2", name: "Invoices" }, mode: "visual", x3: false });
    expect(input().value).toBe("");
    type("Three takes");
    await act(async () => void fireEvent.keyDown(input(), { key: "Enter", metaKey: true }));
    expect(prompt).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Three takes", x3: true }));
  });

  it("two selected frames start two runs, one per target (AC5)", async () => {
    const prompt = vi.fn();
    const { view } = mount({ prompt });
    act(() => view.getState().selectMany(["s1", "s2"]));
    expect(screen.getByTestId("composer-target").textContent).toBe("2 screens");
    act(() => input().focus());
    type("Tighten the header");
    await act(async () => void fireEvent.click(screen.getByTestId("composer-send")));
    expect(prompt.mock.calls.map((c) => c[0].target.frameId)).toEqual(["s1", "s2"]);
  });

  it("⇧Tab cycles Ask → Visual only → Auto only in the input; Auto reverts after the run (AC7)", async () => {
    const prompt = vi.fn();
    mount({ prompt });
    press("Tab", { shiftKey: true }, document.body);
    act(() => input().focus());
    const mode = () => screen.getByTestId("composer-mode");
    expect(mode().textContent).toBe("Visual only");
    press("Tab", { shiftKey: true });
    expect(mode().textContent).toBe("Auto");
    press("Tab", { shiftKey: true });
    expect(mode().textContent).toBe("Ask before edits");
    press("Tab", { shiftKey: true });
    press("Tab", { shiftKey: true });
    expect(mode().getAttribute("data-mode")).toBe("auto");
    type("Go wild");
    await act(async () => void fireEvent.keyDown(input(), { key: "Enter" }));
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ mode: "auto" }));
    expect(mode().textContent).toBe("Visual only");
  });

  it("/make lists the command with its key, the prompt last and highlighted (AC3)", () => {
    const off = registerCommand({ name: "make-component", description: "from the selection", key: "⌥⌘K" });
    try {
      mount({ prompt: vi.fn() });
      act(() => input().focus());
      type("/make");
      const rows = screen.getByTestId("composer-sugg").querySelectorAll('[role="option"]');
      expect(rows[0]!.textContent).toContain("/make-component");
      expect(rows[0]!.textContent).toContain("⌥⌘K");
      expect(rows[rows.length - 1]!.getAttribute("data-testid")).toBe("composer-row-prompt");
      expect(rows[rows.length - 1]!.getAttribute("aria-selected")).toBe("true");
    } finally {
      off();
    }
  });

  it("a screen's name offers Go to and ↵ selects it; ⌘P opens Go to mode (AC3)", () => {
    const { view } = mount({ prompt: vi.fn() });
    act(() => input().focus());
    type("invoices");
    expect(screen.getByTestId("composer-row-place-s2").textContent).toContain("Go to Invoices");
    act(() => input().blur());
    press("p", { metaKey: true, code: "KeyP" }, document.body);
    expect(screen.getByTestId("composer-goto").textContent).toBe("Go to");
    type("invo");
    press("Enter");
    expect(view.getState().selected).toBe("s2");
  });

  it("with no agent, commands still work and the prompt row says how to connect (AC8)", () => {
    const connections = vi.fn();
    mount({ connections });
    act(() => input().focus());
    expect(screen.getByTestId("composer-noagent").textContent).toContain("To prompt, connect an agent.");
    type("Make it calmer");
    expect(screen.getByTestId("composer-row-prompt").textContent).toContain("Connect an agent");
    fireEvent.click(screen.getByText("Sign in to Claude"));
    expect(connections).toHaveBeenCalled();
    type("/go");
    expect(screen.getByTestId("composer-row-command-go-to")).toBeTruthy();
  });

  it("shows no git words (AC10)", () => {
    mount({ prompt: vi.fn() });
    act(() => input().focus());
    type("/");
    const text = screen.getByTestId("composer-wrap").textContent ?? "";
    expect(text).toContain("with the live version");
    expect(text).not.toMatch(/\b(PR|branch|commit|main|push|pull|merge|diff)\b/i);
  });
});
