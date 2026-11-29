// The composer mounted in the new editor (#609, master doc › E10 Composer): ⌘K focuses it and Esc collapses it with
// the draft kept; the selected frame rides in as a chip and ↵ sends one prompt with the mode and ×3; two selected
// frames send two; ⇧Tab cycles the mode only while the input has focus; /make and ⌘P; no agent says how to connect.
import {
  Editor,
  createDocStore,
  createSessionStore,
  createViewStore,
  registerCommand,
  useComposerAnchor,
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
    expect(prompt).toHaveBeenCalledWith({
      text: "Make overdue rows louder",
      target: { frameId: "s2", name: "Invoices" },
      mode: "visual",
      x3: false,
      agent: "claude",
      mentions: [],
    });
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

describe("the composer, part 2: @, +, the agent picker and the frame", () => {
  const TOKENS = [
    { kind: "token" as const, id: "color.danger", label: "color.danger" },
    { kind: "component" as const, id: "StatusPill", label: "StatusPill" },
    { kind: "file" as const, id: "src/pages/invoices.tsx", label: "invoices.tsx" },
  ];

  it("@ lists tokens, components, screens and files; a pick is a grey chip sent with the prompt (AC4, CM-3c, CM-5)", async () => {
    const prompt = vi.fn();
    mount({ prompt, mentionables: () => TOKENS } as EditorCommands & { prompt: typeof prompt });
    act(() => input().focus());
    type("Use @");
    const menu = screen.getByTestId("composer-mention-menu");
    const kinds = Array.from(menu.querySelectorAll(".v-kind")).map((k) => k.textContent);
    expect(kinds).toEqual(expect.arrayContaining(["token", "component", "screen", "file"]));
    expect(screen.queryByTestId("composer-sugg")).toBeNull();
    type("Use @color");
    press("Enter");
    expect(screen.getByTestId("composer-chip-token-color.danger").textContent).toBe("@color.danger");
    expect(input().value).toBe("Use ");
    type("Use for overdue");
    await act(async () => void fireEvent.keyDown(input(), { key: "Enter" }));
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ text: "Use for overdue", mentions: [TOKENS[0]] }));
    expect(screen.queryByTestId("composer-chip-token-color.danger")).toBeNull();
  });

  it("@file: narrows the list; Esc closes the list only; ⌫ at the start takes the last chip off", () => {
    mount({ prompt: vi.fn(), mentionables: () => TOKENS } as EditorCommands);
    act(() => input().focus());
    type("@file:");
    const rows = screen.getByTestId("composer-mention-menu").querySelectorAll('[role="option"]');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.getAttribute("data-testid")).toBe("composer-mention-file-src/pages/invoices.tsx");
    press("Escape");
    expect(screen.queryByTestId("composer-mention-menu")).toBeNull();
    expect(document.activeElement).toBe(input());
    type("x @Stat");
    press("Enter");
    expect(screen.getByTestId("composer-chip-component-StatusPill")).toBeTruthy();
    input().setSelectionRange(0, 0);
    press("Backspace");
    expect(screen.queryByTestId("composer-chip-component-StatusPill")).toBeNull();
  });

  it("@Codex runs this prompt with Codex (CM-3c)", async () => {
    const prompt = vi.fn();
    mount({ prompt });
    act(() => input().focus());
    type("@Codex");
    press("Enter");
    expect(screen.getByTestId("composer-agent").textContent).toBe("Codex");
    type("Try it");
    await act(async () => void fireEvent.keyDown(input(), { key: "Enter" }));
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ agent: "codex" }));
    // @Codex is for that prompt only: the next one goes back to the picked agent.
    expect(screen.getByTestId("composer-agent").textContent).toBe("Claude Code");
  });

  it("the agent picker lists the agents and today's spend, and opens Connections (CM-8, Decisions 29 Nov)", async () => {
    const prompt = vi.fn();
    const connections = vi.fn();
    mount({ prompt, connections, connectedAgents: ["claude", "codex"], agentSpend: { today: 1.2, cap: 5 } } as EditorCommands);
    act(() => input().focus());
    fireEvent.click(screen.getByTestId("composer-agent"));
    const menu = screen.getByTestId("composer-agent-menu");
    expect(Array.from(menu.querySelectorAll('[role="menuitemradio"] span:first-child')).map((s) => s.textContent)).toEqual([
      "Claude Code",
      "Codex",
      "Cursor",
      "All three",
    ]);
    expect(screen.getByTestId("composer-agent-cursor").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("composer-spend").textContent).toBe("$1.20 of $5.00 today");
    fireEvent.click(screen.getByTestId("composer-agent-all"));
    expect(screen.getByTestId("composer-agent").textContent).toBe("All three");
    expect(screen.getByTestId("composer-agent").className).not.toMatch(/grad/);
    type("Three ways");
    await act(async () => void fireEvent.keyDown(input(), { key: "Enter" }));
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ agent: "all" }));
    fireEvent.click(screen.getByTestId("composer-agent"));
    expect(screen.getByTestId("composer-agent-connect").textContent).toContain("Connect another agent");
    fireEvent.click(screen.getByTestId("composer-agent-connect"));
    expect(connections).toHaveBeenCalledTimes(1);
  });

  it("the + menu: Attach (⌘U), Add context opens the @ list, Paste a reference, MCP tools and Connect an MCP tool… (CM-3a)", () => {
    const attach = vi.fn();
    const pasteReference = vi.fn();
    const connections = vi.fn();
    mount({ prompt: vi.fn(), attach, pasteReference, connections, mcpTools: [{ id: "linear", name: "Linear" }] } as EditorCommands);
    act(() => input().focus());
    fireEvent.click(screen.getByTestId("composer-plus"));
    expect(screen.getByTestId("composer-plus-menu").textContent).toContain("Linear");
    expect(screen.queryByTestId("composer-plus-screenshot")).toBeNull();
    fireEvent.click(screen.getByTestId("composer-plus-attach"));
    expect(attach).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("composer-plus-menu")).toBeNull();
    press("u", { metaKey: true, code: "KeyU" });
    expect(attach).toHaveBeenCalledTimes(2);
    press("v", { metaKey: true, shiftKey: true, code: "KeyV" });
    expect(pasteReference).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("composer-plus"));
    fireEvent.click(screen.getByTestId("composer-plus-connect-mcp"));
    expect(connections).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("composer-plus"));
    press("Escape");
    expect(screen.queryByTestId("composer-plus-menu")).toBeNull();
    expect(document.activeElement).toBe(input());
    fireEvent.click(screen.getByTestId("composer-plus"));
    fireEvent.click(screen.getByTestId("composer-plus-context"));
    expect(screen.getByTestId("composer-mention-menu")).toBeTruthy();
  });

  it("a + menu row whose host command hasn't landed is left out", () => {
    mount({ prompt: vi.fn() });
    act(() => input().focus());
    fireEvent.click(screen.getByTestId("composer-plus"));
    const ids = Array.from(screen.getByTestId("composer-plus-menu").querySelectorAll("[data-testid]")).map((e) => e.getAttribute("data-testid"));
    expect(ids).toEqual(["composer-plus-context", "composer-plus-connect-mcp"]);
  });

  it("useComposerAnchor() gives the capsule's rect while the composer is mounted, null after (CM-1, for RN-1)", () => {
    const seen: unknown[] = [];
    function Probe() {
      seen.push(useComposerAnchor());
      return null;
    }
    render(<Probe />);
    mount({ prompt: vi.fn() });
    expect(seen[seen.length - 1]).toEqual(expect.objectContaining({ left: expect.any(Number), top: expect.any(Number), width: expect.any(Number) }));
    cleanup();
    render(<Probe />);
    expect(seen[seen.length - 1]).toBeNull();
  });

  it("with no agent the picker lists every agent as not connected and opens Settings › Connections (CM-8)", () => {
    const { view } = mount({});
    act(() => input().focus());
    expect(screen.getByTestId("composer-agent").textContent).toBe("No agent");
    fireEvent.click(screen.getByTestId("composer-agent"));
    for (const id of ["claude", "codex", "cursor", "all"]) expect(screen.getByTestId(`composer-agent-${id}`).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("composer-agent-connect"));
    expect(view.getState().sheet).toBe("settings");
    expect(view.getState().settingsSection).toBe("connections");
  });

  it("Esc leaves with the draft kept; Esc again clears it (CM-1, Keys)", async () => {
    mount({ prompt: vi.fn() });
    act(() => input().focus());
    type("A draft");
    press("Escape");
    expect(input().value).toBe("A draft");
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    press("Escape", {}, document.body);
    expect(input().value).toBe("");
  });

  it("dropping a file shows Drop to attach and attaches it; offline says prompts queue (CM-1, CM-6)", () => {
    const attach = vi.fn();
    mount({ prompt: vi.fn(), attach, offline: true } as EditorCommands);
    act(() => input().focus());
    expect(screen.getByTestId("composer-offline").textContent).toBe("Offline · prompts queue");
    const wrap = screen.getByTestId("composer-wrap");
    const file = new File(["x"], "ref.png", { type: "image/png" });
    fireEvent.dragOver(wrap, { dataTransfer: { types: ["Files"], files: [file] } });
    expect(screen.getByTestId("composer").className).toContain("v-comp--drop");
    expect(screen.getByTestId("composer-drop").textContent).toBe("Drop to attach");
    fireEvent.drop(wrap, { dataTransfer: { types: ["Files"], files: [file] } });
    expect(attach).toHaveBeenCalledWith([file]);
    expect(screen.queryByTestId("composer-drop")).toBeNull();
  });
});
