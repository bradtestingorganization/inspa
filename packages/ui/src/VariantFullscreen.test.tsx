import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Board } from "./Board.js";
import { atPath, nextIndex, pathOf, type HighlightTarget } from "./VariantFullscreen.js";
import { createVariantsClient, type VariantInfo } from "./variantsApi.js";

afterEach(cleanup);

const three: VariantInfo[] = ["a", "b", "c"].map((l, i) => ({
  id: `dense-pill-${l}`,
  letter: l,
  branch: `inspa/dense-pill-${l}`,
  url: `http://localhost:${5201 + i}/`,
  changedFiles: ["src/components/StatusPill.tsx"],
  summary: `Option ${l.toUpperCase()}: denser pill`,
}));

const ORIGINAL = "http://localhost:5173/";
const highlight: HighlightTarget = { src: "src/components/StatusPill.tsx:12:5", component: "StatusPill", tag: "span" };

function handoffClient(onHandoff?: (body: unknown) => void, status = 200) {
  const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    onHandoff?.(body);
    if (status !== 200) return new Response(JSON.stringify({ error: "push rejected" }), { status });
    const kept = `inspa/${String(body.id)}`;
    return new Response(JSON.stringify({ kept, handoff: { branch: kept, prUrl: "https://github.com/acme/app/pull/9", screenshots: [] } }));
  });
  return createVariantsClient("", fetchImpl as typeof fetch);
}

const dialog = () => screen.getByRole("dialog");
const optionFrame = () => within(dialog()).getByTitle(/^Option [A-Z] full screen$/) as HTMLIFrameElement;
const key = (k: string, target: EventTarget = window) => act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

/** Make the option frame's overlay answer `inspa:get-view` with `url` + scroll, and record what the UI posts to it. */
function fakeOverlay(frame: HTMLIFrameElement, view?: { url: string; scrollX: number; scrollY: number }) {
  const win = frame.contentWindow!;
  const posted: { msg: { type: string; [k: string]: unknown }; origin: string }[] = [];
  vi.spyOn(win, "postMessage").mockImplementation(((msg: { type: string }, origin: string) => {
    posted.push({ msg, origin });
    if (msg.type === "inspa:get-view" && view) {
      setTimeout(() =>
        window.dispatchEvent(
          new MessageEvent("message", { data: { type: "inspa:view", version: 1, ...view }, source: win, origin: new URL(frame.src).origin }),
        ),
      );
    }
  }) as typeof win.postMessage);
  const ready = () =>
    act(() =>
      void window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "inspa:ready", version: 1, url: frame.src },
          source: win,
          origin: new URL(frame.src).origin,
        }),
      ),
    );
  return { posted, ready };
}

function renderBoard(props: Partial<Parameters<typeof Board>[0]> = {}) {
  return render(<Board variants={three} client={handoffClient()} originalUrl={ORIGINAL} highlight={highlight} {...props} />);
}

describe("full-screen option (#187)", () => {
  it("Open shows the option's live dev server at real size with name, summary and a new-tab link", () => {
    renderBoard();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open B full screen" }));

    expect(dialog().getAttribute("aria-label")).toBe("Option B full screen");
    expect(optionFrame().getAttribute("src")).toBe("http://localhost:5202/");
    expect(optionFrame().style.transform).toBe(""); // not a scaled preview
    expect(within(dialog()).getByTestId("fullscreen-option").textContent).toBe("B · inspa/dense-pill-b");
    expect(within(dialog()).getByTestId("fullscreen-summary").textContent).toContain("Option B: denser pill");
    expect(within(dialog()).getByTestId("fullscreen-summary").textContent).toContain("1 file changed");
    const link = within(dialog()).getByRole("link", { name: /Open in new tab/ });
    expect(link.getAttribute("href")).toBe("http://localhost:5202/");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("options asked on a page other than the start page show that page: tiles, full screen and side by side", () => {
    // The Original is the live app on the screen being edited; each option's dev server starts on `/`.
    renderBoard({ originalUrl: "http://localhost:5173/app/team?state=empty" });
    const tiles = ["a", "b", "c"].map((l) => within(screen.getByTestId(`variant-dense-pill-${l}`)).getByTitle(/^Variant [A-C] preview$/));
    expect(tiles.map((t) => t.getAttribute("src"))).toEqual([
      "http://localhost:5201/app/team?state=empty",
      "http://localhost:5202/app/team?state=empty",
      "http://localhost:5203/app/team?state=empty",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Open B full screen" }));
    expect(optionFrame().getAttribute("src")).toBe("http://localhost:5202/app/team?state=empty");
    expect(within(dialog()).getByTestId("fullscreen-newtab").getAttribute("href")).toBe("http://localhost:5202/app/team?state=empty");
  });

  it("double-clicking a tile header opens it too; Back to board and Esc close", () => {
    renderBoard();
    fireEvent.doubleClick(within(screen.getByTestId("variant-dense-pill-c")).getByTitle("inspa/dense-pill-c").parentElement!);
    expect(dialog().getAttribute("aria-label")).toBe("Option C full screen");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Back to board" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open A full screen" }));
    key("Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("failed options can't be opened and are skipped when flipping", async () => {
    const variants = [three[0]!, { ...three[1]!, state: "failed" as const, error: "vite exited" }, three[2]!];
    render(<Board variants={variants} client={handoffClient()} />);
    expect((screen.getByRole("button", { name: "Open B full screen" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.doubleClick(within(screen.getByTestId("variant-dense-pill-b")).getByTitle("inspa/dense-pill-b").parentElement!);
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open A full screen" }));
    key("ArrowRight");
    await waitFor(() => expect(dialog().getAttribute("aria-label")).toBe("Option C full screen"));
  });

  it("← / → buttons and arrow keys flip between options (wrapping), keeping the route and scroll", async () => {
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Open B full screen" }));
    const b = fakeOverlay(optionFrame(), { url: "http://localhost:5202/invoices?status=paid", scrollX: 0, scrollY: 640 });

    key("ArrowRight");
    await waitFor(() => expect(dialog().getAttribute("aria-label")).toBe("Option C full screen"));
    expect(b.posted.map((p) => p.msg.type)).toEqual(["inspa:get-view"]);
    expect(b.posted[0]!.origin).toBe("http://localhost:5202");
    // Same route in C's own dev server.
    await waitFor(() => expect(optionFrame().getAttribute("src")).toBe("http://localhost:5203/invoices?status=paid"));
    await act(async () => {});

    // C's overlay comes up: the UI outlines the selection and restores the scroll.
    const c = fakeOverlay(optionFrame());
    c.ready();
    expect(c.posted.map((p) => p.msg)).toEqual([
      { type: "inspa:highlight", version: 1, ...highlight },
      { type: "inspa:goto", version: 1, scrollX: 0, scrollY: 640 },
    ]);
    expect(c.posted.every((p) => p.origin === "http://localhost:5203")).toBe(true);

    // Next ready (a reload): only the highlight, the scroll was already restored.
    c.ready();
    expect(c.posted.slice(2).map((p) => p.msg.type)).toEqual(["inspa:highlight"]);

    // → wraps to A; ← goes back. No answer from the overlay: still flips, at the option's start page... of the last route.
    fireEvent.click(within(dialog()).getByRole("button", { name: "Next option" }));
    await waitFor(() => expect(dialog().getAttribute("aria-label")).toBe("Option A full screen"));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Previous option" }));
    await waitFor(() => expect(dialog().getAttribute("aria-label")).toBe("Option C full screen"));
  });

  it("arrow keys typed in the notes field don't flip", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Open A full screen" }));
    const notes = within(dialog()).getByLabelText("Notes for A");
    key("ArrowRight", notes);
    expect(dialog().getAttribute("aria-label")).toBe("Option A full screen");
  });

  it("ignores ready messages from other windows or origins", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Open A full screen" }));
    const frame = optionFrame();
    const a = fakeOverlay(frame);
    act(() => void window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready", version: 1, url: "" }, source: window, origin: "http://localhost:5201" })));
    act(() => void window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready", version: 1, url: "" }, source: frame.contentWindow, origin: "http://evil.test" })));
    expect(a.posted).toEqual([]);
  });

  it("viewport presets size the frame: Desktop 1280, Tablet 768, Mobile 390, Fit", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Open A full screen" }));
    const group = within(dialog()).getByRole("group", { name: "Viewport" });
    const preset = (name: string) => within(group).getByRole("button", { name });
    expect(preset("Fit").getAttribute("aria-pressed")).toBe("true");
    expect(optionFrame().style.width).toBe("");
    for (const [name, w] of [["Desktop", "1280px"], ["Tablet", "768px"], ["Mobile", "390px"]] as const) {
      fireEvent.click(preset(name));
      expect(preset(name).getAttribute("aria-pressed")).toBe("true");
      expect(optionFrame().style.width).toBe(w);
    }
    fireEvent.click(preset("Fit"));
    expect(optionFrame().style.width).toBe("");
  });

  it("Compare with original shows the main app next to the option, and outlines the selection there too", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Open B full screen" }));
    const toggle = within(dialog()).getByRole("button", { name: "Compare with original" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const orig = within(dialog()).getByTitle("Original full screen") as HTMLIFrameElement;
    expect(orig.getAttribute("src")).toBe(ORIGINAL);
    expect(within(dialog()).getByText("Original (your app)")).toBeTruthy();
    expect(within(dialog()).getByText("Option B")).toBeTruthy();
    const o = fakeOverlay(orig);
    o.ready();
    expect(o.posted.map((p) => [p.msg.type, p.origin])).toEqual([["inspa:highlight", "http://localhost:5173"]]);
    fireEvent.click(toggle);
    expect(within(dialog()).queryByTitle("Original full screen")).toBeNull();
  });

  it("Compare is disabled when the main app's URL isn't known", () => {
    renderBoard({ originalUrl: null });
    fireEvent.click(screen.getByRole("button", { name: "Open A full screen" }));
    expect((within(dialog()).getByRole("button", { name: "Compare with original" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Pick this one (#335) applies the option with the shared note and no handoff, and leaves full screen", async () => {
    const calls: { path: string; body: unknown }[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ path: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ ok: true, step: { n: 1, kind: "variant", summary: "option C" }, session: { steps: [{}, {}] } }));
    });
    const onContinue = vi.fn();
    renderBoard({ client: createVariantsClient("", fetchImpl as typeof fetch), onContinue });
    fireEvent.click(screen.getByRole("button", { name: "Open B full screen" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Next option" }));
    await waitFor(() => expect(dialog().getAttribute("aria-label")).toBe("Option C full screen"));
    fireEvent.change(within(dialog()).getByLabelText("Notes for C"), { target: { value: "C at full size" } });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Pick this one" }));

    await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls).toEqual([{ path: "/api/variants/continue", body: { id: "dense-pill-c", notes: "C at full size" } }]);
  });

  it("Pick and hand off hands off with the shared note, then returns to the board with the PR link", async () => {
    const bodies: unknown[] = [];
    renderBoard({ client: handoffClient((b) => bodies.push(b)), prompt: "Denser pills" });
    fireEvent.change(screen.getByLabelText("Notes for C"), { target: { value: "C from the board" } });
    fireEvent.click(screen.getByRole("button", { name: "Open B full screen" }));
    // Notes are shared with the board.
    fireEvent.click(within(dialog()).getByRole("button", { name: "Next option" }));
    await waitFor(() => expect(dialog().getAttribute("aria-label")).toBe("Option C full screen"));
    const notes = within(dialog()).getByLabelText("Notes for C") as HTMLInputElement;
    expect(notes.value).toBe("C from the board");
    fireEvent.change(notes, { target: { value: "C at full size" } });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Pick and hand off" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bodies).toEqual([{ id: "dense-pill-c", notes: "C at full size", prompt: "Denser pills" }]);
    expect((await screen.findByTestId("pr-url")).getAttribute("href")).toBe("https://github.com/acme/app/pull/9");
    expect(screen.getByTestId("variant-dense-pill-c").getAttribute("data-picked")).toBe("true");
    expect((screen.getByLabelText("Notes for C") as HTMLTextAreaElement).value).toBe("C at full size");
  });

  it("a failed pick stays in full screen and shows the error", async () => {
    renderBoard({ client: handoffClient(undefined, 409) });
    fireEvent.click(screen.getByRole("button", { name: "Open A full screen" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Pick and hand off" }));
    expect((await within(dialog()).findByRole("alert")).textContent).toBe("Handoff failed: push rejected");
    expect((within(dialog()).getByRole("button", { name: "Pick and hand off" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(dialog()).getByRole("button", { name: "Pick this one" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("helpers", () => {
  it("pathOf / atPath carry a route between dev servers", () => {
    expect(pathOf("http://localhost:5202/invoices?x=1#top")).toBe("/invoices?x=1#top");
    expect(pathOf("nope")).toBe("");
    expect(atPath("http://localhost:5203/", "/invoices?x=1")).toBe("http://localhost:5203/invoices?x=1");
    expect(atPath("http://localhost:5203/", null)).toBe("http://localhost:5203/");
  });

  it("nextIndex wraps and skips failed options", () => {
    const vs = [three[0]!, { ...three[1]!, state: "failed" as const }, three[2]!];
    expect(nextIndex(vs, 0, 1)).toBe(2);
    expect(nextIndex(vs, 2, 1)).toBe(0);
    expect(nextIndex(vs, 0, -1)).toBe(2);
    expect(nextIndex([three[0]!], 0, 1)).toBe(0);
  });
});
