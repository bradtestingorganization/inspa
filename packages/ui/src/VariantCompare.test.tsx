import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Board, MAX_COMPARE } from "./Board.js";
import { changedRanges, editDetailLines, marksFor } from "./editMarks.js";
import type { HighlightTarget } from "./VariantFullscreen.js";
import { defaultLayout } from "./VariantCompare.js";
import { createVariantsClient, type VariantInfo } from "./variantsApi.js";

afterEach(cleanup);

const FILE = "src/components/StatusPill.tsx";
const diff = (line: number) => `@@ -${line},1 +${line},1 @@\n-      <span className="pill">\n+      <span data-inspa-edit="x" className="pill">\n`;
const three: VariantInfo[] = ["a", "b", "c"].map((l, i) => ({
  id: `dense-pill-${l}`,
  letter: l,
  branch: `inspa/dense-pill-${l}`,
  url: `http://localhost:${5201 + i}/`,
  changedFiles: [FILE],
  summary: `Option ${l.toUpperCase()}: denser pill`,
  direction: { name: ["Warm", "Cool", "Fresh"][i]!, changes: [] },
  diffs: [{ file: FILE, status: "modified", diff: diff(12), added: 1, removed: 1, line: 12 }],
}));
const withOutside = (v: VariantInfo): VariantInfo => ({
  ...v,
  changedFiles: [FILE, "src/theme.css"],
  outsideScope: ["src/theme.css"],
  diffs: [...v.diffs!, { file: "src/theme.css", status: "modified", diff: "@@ -3,2 +3,3 @@\n a\n+b\n c\n", added: 1, removed: 0 }],
});

const ORIGINAL = "http://localhost:5173/";
const highlight: HighlightTarget = { src: `${FILE}:12:7`, component: "StatusPill", tag: "span" };

function handoffClient(onHandoff?: (body: unknown) => void) {
  const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    onHandoff?.(body);
    const kept = `inspa/${String(body.id)}`;
    return new Response(JSON.stringify({ kept, handoff: { branch: kept, prUrl: "https://github.com/acme/app/pull/9", screenshots: [] } }));
  });
  return createVariantsClient("", fetchImpl as typeof fetch);
}

function renderBoard(props: Partial<Parameters<typeof Board>[0]> = {}) {
  return render(<Board variants={three} client={handoffClient()} originalUrl={ORIGINAL} highlight={highlight} {...props} />);
}

const dialog = () => screen.getByRole("dialog");
const tick = (L: string) => fireEvent.click(screen.getByRole("checkbox", { name: `Select ${L}` }));
const pane = (name: string) => within(dialog()).getByRole("figure", { name });
const frameOf = (title: string) => within(dialog()).getByTitle(title) as HTMLIFrameElement;

type Posted = { msg: { type: string; [k: string]: unknown }; origin: string };
/** Record what the UI posts to a frame, and let the test speak as that frame's overlay. */
function overlay(frame: HTMLIFrameElement) {
  const win = frame.contentWindow!;
  const posted: Posted[] = [];
  vi.spyOn(win, "postMessage").mockImplementation(((msg: Posted["msg"], origin: string) => {
    posted.push({ msg, origin });
  }) as typeof win.postMessage);
  const origin = new URL(frame.src).origin;
  const say = (data: Record<string, unknown>) =>
    act(() => void window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...data }, source: win, origin })));
  return { posted, say, types: () => posted.map((p) => p.msg.type), ready: () => say({ type: "inspa:ready", url: frame.src }) };
}

describe("selecting options on the board (#272)", () => {
  it("each tile has a checkbox; View selected (N), Select all and Clear follow the selection", () => {
    renderBoard();
    expect(screen.queryByTestId("view-selected")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    tick("B");
    expect(screen.getByTestId("view-selected").textContent).toBe("View selected full screen (1)");
    expect(screen.getByTestId("variant-dense-pill-b").getAttribute("data-selected")).toBe("true");
    tick("C");
    expect(screen.getByTestId("view-selected").textContent).toBe("View selected full screen (2)");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByTestId("view-selected")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByTestId("view-selected").textContent).toBe("View selected full screen (3)");
  });

  it("Shift/⌘-click on a tile header toggles it; a plain click doesn't; failed options can't be selected", () => {
    const variants = [three[0]!, three[1]!, { ...three[2]!, state: "failed" as const, error: "vite exited" }];
    render(<Board variants={variants} client={handoffClient()} />);
    const head = (id: string) => screen.getByTestId(`variant-${id}`).querySelector("header")!;
    fireEvent.click(head("dense-pill-a"));
    expect(screen.queryByTestId("view-selected")).toBeNull();
    fireEvent.click(head("dense-pill-a"), { shiftKey: true });
    fireEvent.click(head("dense-pill-b"), { metaKey: true });
    expect(screen.getByTestId("view-selected").textContent).toContain("(2)");
    fireEvent.click(head("dense-pill-b"), { ctrlKey: true });
    expect(screen.getByTestId("view-selected").textContent).toContain("(1)");
    fireEvent.click(head("dense-pill-c"), { shiftKey: true });
    expect(screen.getByTestId("view-selected").textContent).toContain("(1)");
    expect((screen.getByRole("checkbox", { name: "Select C" }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByTestId("view-selected").textContent).toContain("(2)");
  });

  it(`selects at most ${MAX_COMPARE}`, () => {
    const five = ["a", "b", "c", "d", "e"].map((l, i) => ({
      ...three[0]!,
      id: `p-${l}`,
      letter: l,
      branch: `inspa/p-${l}`,
      url: `http://localhost:${5300 + i}/`,
    }));
    render(<Board variants={five} client={handoffClient()} />);
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByTestId("view-selected").textContent).toContain(`(${MAX_COMPARE})`);
    expect((screen.getByRole("checkbox", { name: "Select E" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("one selected opens today's single full screen (#187)", () => {
    renderBoard();
    tick("B");
    fireEvent.click(screen.getByTestId("view-selected"));
    expect(dialog().getAttribute("aria-label")).toBe("Option B full screen");
  });
});

describe("selected options side by side (#272)", () => {
  it("asked on another page than the start page: every pane opens on that page", () => {
    renderBoard({ originalUrl: "http://localhost:5173/app/team" });
    tick("B");
    tick("C");
    fireEvent.click(screen.getByTestId("view-selected"));
    expect(frameOf("Option B full screen").getAttribute("src")).toBe("http://localhost:5202/app/team");
    expect(frameOf("Option C full screen").getAttribute("src")).toBe("http://localhost:5203/app/team");
  });

  it("2 selected: both live at full height, labelled with letter + direction; Esc keeps the selection", () => {
    renderBoard();
    tick("B");
    tick("C");
    fireEvent.click(screen.getByTestId("view-selected"));
    expect(dialog().getAttribute("aria-label")).toBe("Options B, C full screen");
    expect(within(pane("Option B")).getByText("Cool")).toBeTruthy();
    expect(within(pane("Option C")).getByText("Fresh")).toBeTruthy();
    expect(frameOf("Option B full screen").getAttribute("src")).toBe("http://localhost:5202/");
    expect(frameOf("Option C full screen").getAttribute("src")).toBe("http://localhost:5203/");
    expect(frameOf("Option C full screen").style.transform).toBe("");
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByRole("checkbox", { name: "Select B" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Select C" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId("view-selected"));
    expect(dialog().getAttribute("aria-label")).toBe("Options B, C full screen");
  });

  it("Esc with focus inside a pane (forwarded by its overlay as inspa:key) closes it too (#618)", () => {
    renderBoard();
    tick("B");
    tick("C");
    fireEvent.click(screen.getByTestId("view-selected"));
    const c = overlay(frameOf("Option C full screen"));
    // Not Esc, a modified Esc, a key release, or an Esc from a window that isn't a pane: the view stays.
    c.say({ type: "inspa:key", key: "k", meta: true, ctrl: false, shift: false, alt: false });
    c.say({ type: "inspa:key", key: "Escape", meta: false, ctrl: false, shift: true, alt: false });
    c.say({ type: "inspa:key", key: "Escape", meta: false, ctrl: false, shift: false, alt: false, up: true });
    act(
      () =>
        void window.dispatchEvent(
          new MessageEvent("message", {
            data: { version: 1, type: "inspa:key", key: "Escape", meta: false, ctrl: false, shift: false, alt: false },
            source: window,
            origin: "http://localhost:5203",
          }),
        ),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    c.say({ type: "inspa:key", key: "Escape", meta: false, ctrl: false, shift: false, alt: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByRole("checkbox", { name: "Select B" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Select C" }) as HTMLInputElement).checked).toBe(true);
  });

  it("layout: halves for 2, a row or 2×2 grid for 3–4, and Stack; viewport presets size every pane", () => {
    expect(defaultLayout(2)).toBe("side");
    expect(defaultLayout(3)).toBe("side");
    expect(defaultLayout(4)).toBe("grid");
    renderBoard();
    tick("A");
    tick("B");
    fireEvent.click(screen.getByTestId("view-selected"));
    const stage = () => screen.getByTestId("variant-compare").querySelector(".ip-cmp-stage")!;
    const layout = within(within(dialog()).getByRole("group", { name: "Layout" }));
    expect(stage().getAttribute("data-layout")).toBe("side");
    expect(stage().getAttribute("data-count")).toBe("2");
    expect(layout.queryByRole("button", { name: "Grid" })).toBeNull();
    fireEvent.click(layout.getByRole("button", { name: "Stack" }));
    expect(stage().getAttribute("data-layout")).toBe("stack");
    fireEvent.click(layout.getByRole("button", { name: "Side by side" }));
    expect(stage().getAttribute("data-layout")).toBe("side");
    fireEvent.click(within(within(dialog()).getByRole("group", { name: "Viewport" })).getByRole("button", { name: "Mobile" }));
    expect(frameOf("Option A full screen").style.width).toBe("390px");
    expect(frameOf("Option B full screen").style.width).toBe("390px");
    // Compare with original adds a pane.
    fireEvent.click(within(dialog()).getByRole("button", { name: "Compare with original" }));
    expect(frameOf("Original full screen").getAttribute("src")).toBe(ORIGINAL);
    expect(stage().getAttribute("data-count")).toBe("3");
    expect(layout.getByRole("button", { name: "Grid" })).toBeTruthy();
    fireEvent.click(layout.getByRole("button", { name: "Grid" }));
    expect(stage().getAttribute("data-layout")).toBe("grid");
  });

  it("Remove from view drops a pane (one left = the single view); Open alone shows the #187 view", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByTestId("view-selected"));
    expect(dialog().getAttribute("aria-label")).toBe("Options A, B, C full screen");
    fireEvent.click(within(pane("Option A")).getByRole("button", { name: "Remove A from view" }));
    expect(dialog().getAttribute("aria-label")).toBe("Options B, C full screen");
    fireEvent.click(within(pane("Option B")).getByRole("button", { name: "Remove B from view" }));
    expect(dialog().getAttribute("aria-label")).toBe("Option C full screen");
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(screen.getByTestId("view-selected").textContent).toContain("(1)");

    tick("A");
    fireEvent.click(screen.getByTestId("view-selected"));
    fireEvent.click(within(pane("Option A")).getByRole("button", { name: "Open alone" }));
    expect(dialog().getAttribute("aria-label")).toBe("Option A full screen");
  });

  it("Pick and hand off from a pane hands off with that option's shared note, then returns to the board", async () => {
    const bodies: unknown[] = [];
    renderBoard({ client: handoffClient((b) => bodies.push(b)), prompt: "Denser pills" });
    fireEvent.change(screen.getByLabelText("Notes for C"), { target: { value: "from the board" } });
    tick("B");
    tick("C");
    fireEvent.click(screen.getByTestId("view-selected"));
    const notes = within(pane("Option C")).getByLabelText("Notes for C") as HTMLInputElement;
    expect(notes.value).toBe("from the board");
    fireEvent.change(notes, { target: { value: "C side by side" } });
    fireEvent.click(within(pane("Option C")).getByRole("button", { name: "Pick and hand off" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bodies).toEqual([{ id: "dense-pill-c", notes: "C side by side", prompt: "Denser pills" }]);
    expect((await screen.findByTestId("pr-url")).getAttribute("href")).toBe("https://github.com/acme/app/pull/9");
    expect(screen.getByTestId("variant-dense-pill-c").getAttribute("data-picked")).toBe("true");
  });
});

describe("Show edits (#272)", () => {
  function openBC(props: Partial<Parameters<typeof Board>[0]> = {}) {
    renderBoard(props);
    tick("B");
    tick("C");
    fireEvent.click(screen.getByTestId("view-selected"));
  }

  it("on by default: each option's overlay is asked to outline its diff's lines, with the selection highlighted", () => {
    openBC({ variants: [three[0]!, three[1]!, withOutside(three[2]!)] });
    expect(within(dialog()).getByRole("button", { name: "Show edits" }).getAttribute("aria-pressed")).toBe("true");
    const b = overlay(frameOf("Option B full screen"));
    const c = overlay(frameOf("Option C full screen"));
    b.ready();
    c.ready();
    expect(b.types()).toEqual(["inspa:highlight", "inspa:watch-view", "inspa:mark-edits"]);
    expect(b.posted.every((p) => p.origin === "http://localhost:5202")).toBe(true);
    expect(b.posted[2]!.msg).toEqual({
      type: "inspa:mark-edits",
      version: 1,
      requestId: "dense-pill-b",
      marks: [{ file: FILE, lines: [[12, 12]] }],
    });
    expect((c.posted[2]!.msg.marks as unknown[])[1]).toEqual({ file: "src/theme.css", lines: [[4, 4]], outside: true });
    expect(within(pane("Option B")).getByTestId("edits-count-dense-pill-b").textContent).toBe("Finding edits…");
  });

  it("edits found → count per pane, before styles read from the original, badges get before → after", () => {
    openBC({ beforeStyles: { "background-color": "rgb(255, 255, 255)" } });
    const before = overlay(frameOf("Original (reads styles before the edits)"));
    expect(frameOf("Original (reads styles before the edits)").getAttribute("aria-hidden")).toBe("true");
    before.ready();
    const b = overlay(frameOf("Option B full screen"));
    b.ready();
    const edit = {
      key: `${FILE}:12:7|`,
      n: 1,
      src: `${FILE}:12:7`,
      component: "StatusPill",
      tag: "span",
      outside: false,
      count: 1,
      styles: { "background-color": "rgb(191, 219, 254)", "font-weight": "700" },
    };
    const other = { ...edit, key: `${FILE}:20:9|`, n: 2, src: `${FILE}:20:9`, tag: "em", styles: { "font-weight": "700" } };
    b.say({ type: "inspa:edits", requestId: "dense-pill-b", edits: [edit, other] });
    expect(within(pane("Option B")).getByTestId("edits-count-dense-pill-b").textContent).toBe("2 edits");
    // Both elements are looked up in the original app.
    const asks = before.posted.filter((p) => p.msg.type === "inspa:inspect").map((p) => p.msg);
    expect(asks).toEqual([
      { type: "inspa:inspect", version: 1, requestId: `before:${edit.key}`, src: edit.src, component: "StatusPill", tag: "span" },
      { type: "inspa:inspect", version: 1, requestId: `before:${other.key}`, src: other.src, component: "StatusPill", tag: "em" },
    ]);
    const details = () => b.posted.filter((p) => p.msg.type === "inspa:edit-details").at(-1)!.msg.details as Array<{ key: string; lines: string[] }>;
    // Before the original answers: the selection falls back to the board's before styles.
    expect(details()[0]!.lines).toContain("background-color: rgb(255, 255, 255) → rgb(191, 219, 254)");
    expect(details()[1]!.lines).toContain("Reading the original…");
    before.say({ type: "inspa:styles", requestId: `before:${other.key}`, found: true, styles: { "font-weight": "400" } });
    expect(details()[1]!.lines).toEqual([`<StatusPill> ${FILE}:20`, "font-weight: 400 → 700"]);
    before.say({ type: "inspa:styles", requestId: `before:${edit.key}`, found: false });
    expect(details()[0]!.lines).toContain("background-color: rgb(255, 255, 255) → rgb(191, 219, 254)");
  });

  it("toggling Show edits off clears the outlines and stops reading the original", () => {
    openBC();
    const b = overlay(frameOf("Option B full screen"));
    b.ready();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Show edits" }));
    expect(b.posted.at(-1)!.msg).toEqual({ type: "inspa:mark-edits", version: 1, requestId: "dense-pill-b", marks: [] });
    expect(within(dialog()).queryByTitle("Original (reads styles before the edits)")).toBeNull();
    expect(within(pane("Option B")).queryByTestId("edits-count-dense-pill-b")).toBeNull();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Show edits" }));
    expect((b.posted.at(-1)!.msg.marks as unknown[]).length).toBe(1);
  });
});

describe("sync (#272)", () => {
  function openBC() {
    renderBoard();
    tick("B");
    tick("C");
    fireEvent.click(screen.getByTestId("view-selected"));
    const b = overlay(frameOf("Option B full screen"));
    const c = overlay(frameOf("Option C full screen"));
    b.ready();
    c.ready();
    // First reports after loading only say where each pane is.
    b.say({ type: "inspa:view", url: "http://localhost:5202/", scrollX: 0, scrollY: 0 });
    c.say({ type: "inspa:view", url: "http://localhost:5203/", scrollX: 0, scrollY: 0 });
    return { b, c };
  }

  it("scrolling one pane scrolls the others; the moved pane's echo is ignored", () => {
    const { b, c } = openBC();
    expect(c.types()).not.toContain("inspa:goto");
    b.say({ type: "inspa:view", url: "http://localhost:5202/", scrollX: 0, scrollY: 480 });
    expect(c.posted.at(-1)!.msg).toEqual({ type: "inspa:goto", version: 1, scrollX: 0, scrollY: 480 });
    // C reports the scroll it was moved to: not sent back to B.
    c.say({ type: "inspa:view", url: "http://localhost:5203/", scrollX: 0, scrollY: 470 });
    expect(b.types()).not.toContain("inspa:goto");
  });

  it("navigating one pane opens the same route in the others, then restores the scroll there", () => {
    const { b } = openBC();
    b.say({ type: "inspa:view", url: "http://localhost:5202/invoices?status=paid", scrollX: 0, scrollY: 120 });
    const cFrame = frameOf("Option C full screen");
    expect(cFrame.src).toBe("http://localhost:5203/invoices?status=paid");
    const c = overlay(cFrame); // the navigated frame's new page
    c.ready();
    expect(c.posted.filter((p) => p.msg.type === "inspa:goto").at(-1)!.msg).toEqual({ type: "inspa:goto", version: 1, scrollX: 0, scrollY: 120 });
    // The original pane, added later, opens at the shared route.
    fireEvent.click(within(dialog()).getByRole("button", { name: "Compare with original" }));
    expect(frameOf("Original full screen").getAttribute("src")).toBe("http://localhost:5173/invoices?status=paid");
  });

  it("Sync scroll off stops following and tells the overlays to stop watching", () => {
    const { b, c } = openBC();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Sync scroll" }));
    expect(c.posted.at(-1)!.msg).toEqual({ type: "inspa:watch-view", version: 1, on: false });
    const n = c.posted.length;
    b.say({ type: "inspa:view", url: "http://localhost:5202/", scrollX: 0, scrollY: 900 });
    expect(c.posted.length).toBe(n);
  });

  it("ignores messages from other origins", () => {
    const { b, c } = openBC();
    const win = frameOf("Option B full screen").contentWindow!;
    act(
      () =>
        void window.dispatchEvent(
          new MessageEvent("message", {
            data: { type: "inspa:view", version: 1, url: "x", scrollX: 0, scrollY: 999 },
            source: win,
            origin: "http://evil.test",
          }),
        ),
    );
    expect(c.types()).not.toContain("inspa:goto");
    expect(b.types()).not.toContain("inspa:goto");
  });
});

describe("edit marks helpers (#272)", () => {
  it("changedRanges reads new-side lines from unified hunks", () => {
    expect(changedRanges(diff(12))).toEqual([[12, 12]]);
    expect(changedRanges("@@ -3,2 +3,4 @@\n a\n+b\n+c\n d\n@@ -40,3 +42,2 @@\n x\n-y\n z\n")).toEqual([
      [4, 5],
      [42, 42],
    ]);
    // A pure deletion at the end of a hunk marks the line above it.
    expect(changedRanges("@@ -5,2 +5,1 @@\n a\n-b\n")).toEqual([[5, 5]]);
    expect(changedRanges("@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n")).toEqual([[1, 1]]);
    expect(changedRanges("")).toEqual([]);
  });

  it("marksFor flags outside-scope files and skips deleted or binary ones", () => {
    const v = withOutside(three[0]!);
    v.diffs!.push({ file: "logo.png", status: "modified", diff: "", added: 0, removed: 0, binary: true });
    v.diffs!.push({ file: "src/old.tsx", status: "deleted", diff: "@@ -1 +0,0 @@\n-a\n", added: 0, removed: 1 });
    v.diffs!.push({ file: "src/big.tsx", status: "modified", diff: "", added: 1, removed: 0, truncated: true, line: 7 });
    expect(marksFor(v)).toEqual([
      { file: FILE, lines: [[12, 12]] },
      { file: "src/theme.css", lines: [[4, 4]], outside: true },
      { file: "src/big.tsx", lines: [[7, 7]] },
    ]);
    expect(marksFor({ ...three[0]!, diffs: undefined })).toEqual([]);
  });

  it("editDetailLines says what changed, or why it can't", () => {
    const e = { key: "k", n: 1, src: `${FILE}:12:7`, component: "StatusPill", tag: "span", outside: true, count: 3, styles: { color: "red" } };
    expect(editDetailLines(e, { color: "blue" })).toEqual([`<StatusPill> ${FILE}:12  ⚠ also changed  (×3)`, "color: blue → red"]);
    expect(editDetailLines(e, { color: "red", width: "10px" })[1]).toBe("No style changes (markup or text changed).");
    expect(editDetailLines(e, null)[1]).toBe("Not on the original page: new or moved element.");
    expect(editDetailLines(e, undefined, true)[1]).toBe("Reading the original…");
  });
});
