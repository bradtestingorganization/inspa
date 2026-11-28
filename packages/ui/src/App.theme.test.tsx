// Theme preview (#289): the canvas Theme control appears when the overlay reports a theme
// mechanism, forces the chosen theme in every frame (and again after a reload), and the
// Inspector matches tokens by their values in the forced theme.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { themedTokens } from "./tokens.js";
import { themeLabel } from "./Workspace.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const SRC = "src/components/Card.tsx:5:10";
const TOKENS = [
  { name: "--color-surface", value: "#ffffff", file: "src/tokens.css" },
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
];

function post(data: Record<string, unknown>, source?: Window | null) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { version: PROTOCOL_VERSION, ...data }, origin: APP, source: source ?? null }));
  });
}

const themesMsg = (forced: string | null, properties: Record<string, string> = {}) => ({
  type: "inspa:themes",
  mechanisms: [{ kind: "attribute", name: "data-theme", target: "html", values: ["dark"] }],
  themes: ["light", "dark"],
  forced,
  properties,
});

async function setup() {
  const api: InspaApi = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: ["src/tokens.css"], tokens: TOKENS })),
    edit: vi.fn(async () => ({ ok: true })),
  };
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  const sent = () => spy.mock.calls.map((c) => c[0] as { type: string; theme?: unknown });
  return { frame, spy, sent };
}

describe("Theme preview (#289)", () => {
  it("shows no Theme control until the overlay reports a theme mechanism", async () => {
    await setup();
    expect(screen.queryByRole("group", { name: "Theme" })).toBeNull();
    post({ ...themesMsg(null), themes: [], mechanisms: [] });
    expect(screen.queryByRole("group", { name: "Theme" })).toBeNull();
    post(themesMsg(null));
    const group = screen.getByRole("group", { name: "Theme" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["System", "Light", "Dark"]);
    expect(within(group).getByRole("button", { name: "System" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("forces the chosen theme, re-forces it when the frame reloads, and System clears it", async () => {
    const { frame, sent, spy } = await setup();
    post(themesMsg(null));
    const group = screen.getByRole("group", { name: "Theme" });
    fireEvent.click(within(group).getByRole("button", { name: "Dark" }));
    expect(sent()).toContainEqual({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: "dark" });
    expect(within(group).getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");

    spy.mockClear();
    post({ type: "inspa:ready", url: `${APP}/` }, frame.contentWindow);
    expect(sent()).toContainEqual({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: "dark" });

    // A frame that reloads before its styles load reports no themes yet: the control stays.
    post({ ...themesMsg("dark"), themes: [], mechanisms: [] });
    fireEvent.click(within(screen.getByRole("group", { name: "Theme" })).getByRole("button", { name: "System" }));
    expect(sent()).toContainEqual({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: null });
  });

  it("the Inspector matches tokens by their forced-theme values", async () => {
    await setup();
    post(themesMsg(null, { "--color-surface": "#ffffff" }));
    openPanel("Inspector");
    post({ type: "inspa:computed-style", src: SRC, style: { "background-color": "rgb(255, 255, 255)" } });
    post({
      type: "inspa:select",
      src: SRC,
      source: { file: "src/components/Card.tsx", line: 5, column: 10 },
      component: "Card",
      tag: "section",
      props: {},
      rect: { x: 0, y: 0, width: 10, height: 10 },
      label: "<Card>",
      text: "",
    });
    const panel = screen.getByRole("complementary", { name: "Inspector" });
    expect((await within(panel).findByTestId("token-background-color")).textContent).toBe("--color-surface");

    fireEvent.click(within(screen.getByRole("group", { name: "Theme" })).getByRole("button", { name: "Dark" }));
    post(themesMsg("dark", { "--color-surface": "#17191e" }));
    post({ type: "inspa:computed-style", src: SRC, style: { "background-color": "rgb(23, 25, 30)" } });
    expect((await within(panel).findByTestId("token-background-color")).textContent).toBe("--color-surface");
  });
});

describe("theme helpers (#289)", () => {
  it("themedTokens swaps in the forced theme's values", () => {
    expect(themedTokens(TOKENS, { "--color-surface": " #17191e ", "--other": "1px" })).toEqual([
      { name: "--color-surface", value: "#17191e", file: "src/tokens.css" },
      TOKENS[1],
    ]);
  });

  it("themeLabel", () => {
    expect(themeLabel("dark")).toBe("Dark");
    expect(themeLabel("high-contrast")).toBe("High contrast");
  });
});
