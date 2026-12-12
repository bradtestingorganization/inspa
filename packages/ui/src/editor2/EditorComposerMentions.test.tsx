// The composer's @ list (#609, master doc › E10 Composer CM-3c, CM-5) when the host's tokens and components land after
// the list opened (#1147: editor-composer-core's "@ lists the screens and agents" failed whenever @ was typed before
// the host's one fetch came back, because the open list never read them again). Mounted in a real Editor under jsdom
// with the host's real commands (`useHostComposer`), and the fetch held until the test lets it go.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor, NO_SNAPSHOTS, type EditorCommands, type Frame } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { InspaApi } from "../api.js";
import { useHostComposer } from "./hostComposer.js";

const INVOICES: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 100, y: 50, w: 640, h: 400, src: "http://localhost:5173/invoices" };

beforeEach(() => {
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(900);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The host's tokens fetch, held open until `land()`. */
function heldTokens() {
  let land: () => void = () => undefined;
  const tokens = new Promise<{ files: string[]; tokens: { name: string; value: string; file: string }[] }>((resolve) => {
    land = () => resolve({ files: ["src/tokens.css"], tokens: [{ name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" }] });
  });
  const api = { getTokens: () => tokens, getComponents: async () => [{ name: "Button" }] } as unknown as InspaApi;
  return { api, land: () => land() };
}

function mount(api: InspaApi) {
  const view = createViewStore({ reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [INVOICES], loaded: true });
  const runs = { store: createStore(() => ({ runs: [] as { state: string }[] })) } as never;
  function Host() {
    const commands = useHostComposer(api, doc as never, runs, null);
    return <Editor session={createSessionStore({})} doc={doc} view={view} snapshots={NO_SNAPSHOTS} commands={commands as EditorCommands} />;
  }
  render(<Host />);
}

async function type(text: string) {
  const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;
  await act(async () => fireEvent.focus(input));
  await act(async () => fireEvent.change(input, { target: { value: text, selectionStart: text.length } }));
}

describe("the @ list and the host's mentionables (E10 CM-3c)", () => {
  it("shows the host's tokens and components once they land, in the list already open, with no other key", async () => {
    const { api, land } = heldTokens();
    mount(api);
    await type("Match @");
    expect(screen.getByTestId("composer-mention-menu")).toBeTruthy();
    expect(screen.getByTestId("composer-mention-screen-inv")).toBeTruthy();
    expect(screen.queryByTestId("composer-mention-token---color-accent")).toBeNull();

    await act(async () => land());

    expect(screen.getByTestId("composer-mention-token---color-accent").textContent).toContain("token");
    expect(screen.getByTestId("composer-mention-component-Button").textContent).toContain("component");
  });

  it("shows them at once when they landed before the @", async () => {
    const { api, land } = heldTokens();
    mount(api);
    await act(async () => land());
    await type("Match @");
    expect(screen.getByTestId("composer-mention-token---color-accent")).toBeTruthy();
  });
});
