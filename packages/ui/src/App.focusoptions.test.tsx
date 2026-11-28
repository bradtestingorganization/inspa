/**
 * Focused on the canvas, "3 options" are frames above the screen (CanvasOptions), not a board over the editor: the
 * editor stays on the live screen, the options land in the board state the canvas draws, and Pick on a frame (a
 * `pickRequest` from Home) keeps that option as the board's Pick does.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
