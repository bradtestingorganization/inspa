/**
 * Focused on the canvas, "3 options" are frames above the screen (CanvasOptions), not a board over the editor: the
 * editor stays on the live screen, the options land in the board state the canvas draws, and Pick on a frame (a
 * `pickRequest` from Home) keeps that option as the board's Pick does.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App, type BoardState } from "./App.js";
import type { HostedFrame } from "./Canvas.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import type { CreateVariantsRequest, VariantInfo, VariantsClient } from "./variantsApi.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const selectMsg: SelectMessage = {
  type: "inspa:select",
  version: PROTOCOL_VERSION,
  src: "src/components/StatusPill.tsx:12:5",
  source: { file: "src/components/StatusPill.tsx", line: 12, column: 5 },
  component: "StatusPill",
  tag: "span",
  props: {},
  rect: { x: 0, y: 0, width: 10, height: 10 },
  label: "<StatusPill> src/components/StatusPill.tsx:12",
  text: "Paid",
};

const variantsFor = (slug: string, n: number): VariantInfo[] =>
  Array.from({ length: n }, (_, i) => {
    const l = String.fromCharCode(97 + i);
    return { id: `${slug}-${l}`, letter: l, branch: `inspa/${slug}-${l}`, url: `http://localhost:${5180 + i}/` };
  });

function hostFrame(): HostedFrame {
  const frame = document.createElement("iframe");
  frame.title = "Screen /invoices";
  document.body.appendChild(frame);
  const body = document.createElement("div");
  document.body.appendChild(body);
  return { frame, body, w: 1280, h: 800 };
}

describe("options of a focused screen (focus on the canvas)", () => {
  it("are made without a board over the editor, and Pick on a frame keeps that option", async () => {
    const continueWith = vi.fn(async () => ({ step: { n: 1, kind: "variant", summary: "option B" }, steps: 1 }));
    const client: VariantsClient = {
      create: vi.fn(async (req: CreateVariantsRequest) => variantsFor(req.slug!, req.n!)),
      list: vi.fn(async () => []),
      handoff: vi.fn(),
      continueWith,
    };
    const api: InspaApi = { getConfig: vi.fn(async () => ({ appUrl: APP })), edit: vi.fn() };
    const host = hostFrame();
    let boardNow: BoardState = { kind: "none" };
    function Focused({ pickRequest }: { pickRequest?: { letter: string; n: number } }) {
      const [board, setBoard] = useState<BoardState>({ kind: "none" });
      boardNow = board;
      return (
        <App
          api={api}
          variantsClient={client}
          search=""
          focused
          initialRoute="/invoices"
          initialAppUrl={APP}
          host={host}
          onHostSrc={() => {}}
          board={board}
          onBoard={setBoard}
          {...(pickRequest ? { pickRequest } : {})}
        />
      );
    }
    const { rerender } = render(<Focused />);
    await act(async () => {});
    act(() => void window.dispatchEvent(new MessageEvent("message", { data: selectMsg, origin: APP, source: host.frame.contentWindow })));
    const input = screen.getByLabelText("Describe the change") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Dense pill, give me 3 options" } });
    fireEvent.click(screen.getByRole("button", { name: "Create 3" }));

    await waitFor(() => expect(boardNow.kind).toBe("ready"));
    expect(client.create).toHaveBeenCalledTimes(1);
    // No board over the editor: the canvas draws the options above the screen.
    expect(screen.queryByTestId("board-view")).toBeNull();

    rerender(<Focused pickRequest={{ letter: "B", n: 1 }} />);
    await waitFor(() => expect(continueWith).toHaveBeenCalledTimes(1));
    expect((continueWith.mock.calls[0] as unknown[])[0]).toBe("dense-pill-b");
    // Kept: the other options go.
    await waitFor(() => expect(boardNow.kind).toBe("none"));
    expect(continueWith).toHaveBeenCalledTimes(1);
  });
});

describe("the right panel's Options tab (#148)", () => {
  function setup() {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const continueWith = vi.fn(async () => ({ step: { n: 1, kind: "variant", summary: "option B" }, steps: 1 }));
    const regenerate = vi.fn(async (id: string) => {
      const keep = id;
      const all = variantsFor("dense-pill", 3);
      const fresh = all.map((v) => (v.id === keep ? v : { ...v, id: `${v.id}-2`, headline: `Like B ${v.letter}` }));
      return { variants: fresh, replaced: Object.fromEntries(all.filter((v) => v.id !== keep).map((v) => [v.id, `${v.id}-2`])), failures: [] };
    });
    const client: VariantsClient = {
      create: vi.fn(async (req: CreateVariantsRequest) => {
        await held;
        return variantsFor(req.slug!, req.n!);
      }),
      list: vi.fn(async () => []),
      handoff: vi.fn(),
      continueWith,
      regenerate,
    };
    const api: InspaApi = { getConfig: vi.fn(async () => ({ appUrl: APP })), edit: vi.fn() };
    const host = hostFrame();
    const state: { board: BoardState; view: string } = { board: { kind: "none" }, view: "side" };
    function Focused() {
      const [board, setBoard] = useState<BoardState>({ kind: "none" });
      const [view, setView] = useState<"side" | "phone">("side");
      state.board = board;
      state.view = view;
      return (
        <App
          api={api}
          variantsClient={client}
          search=""
          focused
          initialRoute="/invoices"
          initialAppUrl={APP}
          host={host}
          onHostSrc={() => {}}
          board={board}
          onBoard={setBoard}
          optionsView={view}
          onOptionsView={setView}
        />
      );
    }
    return { client, continueWith, regenerate, host, state, release: () => release(), Focused };
  }
  const tab = () => screen.queryByRole("tab", { name: "Options" });
  const row = (letter: string) => screen.getAllByTestId("options-tab-row").find((r) => r.dataset.letter === letter)!;

  async function askForThree(s: ReturnType<typeof setup>) {
    render(<s.Focused />);
    await act(async () => {});
    expect(tab()).toBeNull();
    act(() => void window.dispatchEvent(new MessageEvent("message", { data: selectMsg, origin: APP, source: s.host.frame.contentWindow })));
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "Dense pill, give me 3 options" } });
    fireEvent.click(screen.getByRole("button", { name: "Create 3" }));
  }

  it("opens as the options are asked for, goes Writing → Ready, and Pick keeps the option as the tile's Pick does", async () => {
    const s = setup();
    await askForThree(s);
    await waitFor(() => expect(tab()?.getAttribute("aria-selected")).toBe("true"));
    expect(within(screen.getByTestId("right-panel")).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Design", "Options", "Changes", "Review"]);
    expect(screen.getByTestId("options-tab-head").textContent).toBe("<StatusPill>“Dense pill, give me 3 options” · 3 options");
    expect(screen.getAllByTestId("options-tab-row").map((r) => r.dataset.state)).toEqual(["writing", "writing", "writing"]);

    await act(async () => s.release());
    await waitFor(() => expect(screen.getAllByTestId("options-tab-row").map((r) => r.dataset.state)).toEqual(["ready", "ready", "ready"]));
    fireEvent.click(within(screen.getByRole("group", { name: "Options view" })).getByRole("button", { name: "Phone" }));
    expect(s.state.view).toBe("phone");

    fireEvent.click(within(row("B")).getByRole("button", { name: "Pick B" }));
    await waitFor(() => expect(s.continueWith).toHaveBeenCalledTimes(1));
    expect((s.continueWith.mock.calls[0] as unknown[])[0]).toBe("dense-pill-b");
    await waitFor(() => expect(s.state.board.kind).toBe("none"));
    // The tab goes away, and the panel shows Changes, where the pick landed.
    expect(tab()).toBeNull();
    expect(screen.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true");
  });

  it("Ask for 3 more like B keeps B and replaces the others; Discard all options drops the set", async () => {
    const s = setup();
    s.release();
    await askForThree(s);
    await waitFor(() => expect(s.state.board.kind).toBe("ready"));
    fireEvent.click(within(row("B")).getByRole("button", { name: /^B / }));
    fireEvent.click(screen.getByRole("button", { name: "Ask for 3 more like B" }));
    await waitFor(() => expect(s.regenerate).toHaveBeenCalledWith("dense-pill-b", "more"));
    await waitFor(() => expect(s.state.board.kind === "ready" && s.state.board.variants.map((v) => v.id)).toEqual(["dense-pill-a-2", "dense-pill-b", "dense-pill-c-2"]));
    expect(row("A").textContent).toContain("Like B a");

    fireEvent.click(screen.getByRole("button", { name: "Discard all options" }));
    await waitFor(() => expect(s.state.board.kind).toBe("none"));
    expect(s.continueWith).not.toHaveBeenCalled();
    expect(tab()).toBeNull();
    expect(screen.getByRole("tab", { name: "Design" }).getAttribute("aria-selected")).toBe("true");
  });
});
