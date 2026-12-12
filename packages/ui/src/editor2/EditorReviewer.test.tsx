// The composer for a reviewer in a shared session (#609, master doc › E10 Composer state 6 "Reviewer in a session";
// E13 PP-7, PP-10), mounted in a real Editor under jsdom. A reviewer can't prompt: the composer reads "Comment on
// anything, or write @agent to propose a change", with no agent sign-in row and no Draft frame or Sketch tools. ↵ pins
// a comment on the selected element (POST /api/session/notes); with @agent it also files a proposal for an editor
// (POST /api/session/asks). A viewer gets no composer; a local session (the host) keeps the prompting one.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor, NO_SNAPSHOTS, type Frame } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const VW = 1440;
const VH = 900;
const ORIGIN = "http://localhost:5173";
const FRAME: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 100, y: 50, w: 640, h: 400, src: `${ORIGIN}/invoices` };
const BOXES = [{ src: "StatusPill.tsx:3:10", tag: "span", component: "StatusPill", x: 300, y: 40, width: 60, height: 20 }];

type Call = { path: string; body: Record<string, unknown> | undefined };
let calls: Call[] = [];

beforeEach(() => {
  calls = [];
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(VW);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(VH);
  const notes: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ path, body });
      if (path === "/api/session/notes" && body) notes.push({ id: `n${notes.length + 1}`, n: notes.length + 1, ...body });
      const answer = path.startsWith("/api/session/notes") ? { notes, you: "Rae" } : path.startsWith("/api/session/asks") ? { asks: [] } : {};
      return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(role?: string) {
  const view = createViewStore({ reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [FRAME], loaded: true });
  const session = createSessionStore(role ? { you: { id: "rae", name: "Rae", role } } : {});
  render(<Editor session={session} doc={doc} view={view} snapshots={NO_SNAPSHOTS} />);
  const iframe = document.querySelector<HTMLIFrameElement>(`[data-frame="inv"] iframe`)!;
  return { win: iframe.contentWindow! };
}

async function selectStatusPill(win: Window) {
  const posted = vi.spyOn(win, "postMessage").mockImplementation(() => undefined);
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready", version: 1, url: FRAME.src }, origin: ORIGIN, source: win }));
  });
  const ask = posted.mock.calls.map((c) => c[0] as { type: string; requestId: string }).find((m) => m.type === "inspa:get-boxes")!;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "inspa:boxes", version: 1, requestId: ask.requestId, scrollX: 0, scrollY: 0, width: 640, height: 400, boxes: BOXES },
        origin: ORIGIN,
        source: win,
      }),
    );
  });
  const body = document.querySelector('[data-frame="inv"] .ed-frame')!;
  act(() => void body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: FRAME.x + 310, clientY: FRAME.y + 48 })));
  act(() => void body.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: FRAME.x + 310, clientY: FRAME.y + 48 })));
}

const input = () => screen.getByTestId("composer-input") as HTMLTextAreaElement;
const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

describe("the reviewer's composer (E10 state 6, PP-7)", () => {
  it("reads 'Comment on anything, or write @agent to propose a change', with no sign-in row and no Draft or Sketch", () => {
    mount("Reviewer");
    expect(input().placeholder).toBe("Comment on anything, or write @agent to propose a change");
    fireEvent.focus(input());
    expect(screen.getByTestId("composer-review")).toBeTruthy();
    expect(screen.queryByTestId("composer-noagent")).toBeNull();
    expect(screen.queryByText("Sign in to Claude")).toBeNull();
    expect(screen.queryByTestId("composer-tool-draft")).toBeNull();
    expect(screen.queryByTestId("composer-tool-sketch")).toBeNull();
  });

  it("with nothing selected, ↵ says to select something and sends nothing; selecting puts the live hint back", async () => {
    const { win } = mount("Reviewer");
    fireEvent.focus(input());
    fireEvent.change(input(), { target: { value: "Too loud" } });
    expect(screen.getByTestId("composer-review-hint").textContent).toBe("Select something to comment on");
    fireEvent.keyDown(input(), { key: "Enter" });
    await flush();
    expect(calls.filter((c) => c.body)).toEqual([]);
    expect(input().value).toBe("Too loud");
    await selectStatusPill(win);
    await flush();
    // The press on the canvas collapsed the composer (a press outside leaves it); the text stays as its draft.
    fireEvent.focus(input());
    expect(screen.getByTestId("composer-review-hint").textContent).toBe("Comments on StatusPill");
  });

  it("pins a comment on the selected element; @agent also files a proposal for an editor", async () => {
    const { win } = mount("Reviewer");
    await selectStatusPill(win);
    fireEvent.focus(input());
    fireEvent.change(input(), { target: { value: "Too loud" } });
    expect(screen.getByTestId("composer-review-hint").textContent).toBe("Comments on StatusPill");
    expect(screen.getByTestId("composer-review-send").getAttribute("aria-label")).toBe("Comment");
    fireEvent.keyDown(input(), { key: "Enter" });
    await flush();
    await flush();
    expect(calls.filter((c) => c.body)).toEqual([
      { path: "/api/session/notes", body: { src: "StatusPill.tsx:3:10", text: "Too loud", component: "StatusPill", route: "/invoices", author: "Rae" } },
    ]);
    expect(input().value).toBe("");

    calls = [];
    fireEvent.change(input(), { target: { value: "@agent make it quieter" } });
    expect(screen.getByTestId("composer-review-send").getAttribute("aria-label")).toBe("Propose");
    fireEvent.click(screen.getByTestId("composer-review-send"));
    await flush();
    await flush();
    expect(calls.filter((c) => c.body).map((c) => [c.path, c.body])).toEqual([
      ["/api/session/notes", { src: "StatusPill.tsx:3:10", text: "@agent make it quieter", component: "StatusPill", route: "/invoices", author: "Rae" }],
      [
        "/api/session/asks",
        {
          from: "Rae",
          role: "Reviewer",
          src: "StatusPill.tsx:3:10",
          text: "@agent make it quieter",
          component: "StatusPill",
          route: "/invoices",
          noteId: "n2",
        },
      ],
    ]);
  });

  it("a viewer gets no composer; a local session (the host) keeps the prompting one", () => {
    mount("Viewer");
    expect(screen.queryByTestId("composer-input")).toBeNull();
    cleanup();
    mount();
    expect(input().placeholder).not.toContain("@agent to propose");
    fireEvent.focus(input());
    expect(screen.queryByTestId("composer-review")).toBeNull();
  });
});
