import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type A11yFacts, type SelectMessage } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const SRC = "src/billing/InvoicesPage.tsx:33:13";

const TOKENS = [
  { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
  { name: "--color-accent-hover", value: "#1f47e0", file: "src/tokens.css" },
  { name: "--color-accent-contrast", value: "#ffffff", file: "src/tokens.css" },
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
];

const FACTS: A11yFacts = {
  color: "rgb(255, 255, 255)",
  backgrounds: ["rgb(43, 89, 255)"],
  fontSize: "14px",
  fontWeight: "500",
  name: "New invoice",
  nameFrom: "contents",
  role: "button",
  missingLabel: false,
  focusable: true,
  tabIndex: 0,
};

function selectMsg(): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: SRC,
    source: { file: "src/billing/InvoicesPage.tsx", line: 33, column: 13 },
    component: "InvoicesPage",
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<InvoicesPage> src/billing/InvoicesPage.tsx:33",
    text: "New invoice",
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

const a11yMsg = (facts: Partial<A11yFacts> = {}) => ({ type: "inspa:a11y", version: PROTOCOL_VERSION, src: SRC, facts: { ...FACTS, ...facts } });

function mockApi(): InspaApi & { edit: ReturnType<typeof vi.fn> } {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: ["src/tokens.css"], tokens: TOKENS })),
    edit: vi.fn(async () => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"] })),
  };
}

async function setup(api = mockApi()) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  openPanel("Inspector");
  post(a11yMsg());
  post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: { color: FACTS.color, "background-color": FACTS.backgrounds[0] } });
  post(selectMsg());
  const panel = screen.getByRole("complementary", { name: "Inspector" });
  const section = await within(panel).findByRole("region", { name: "Accessibility" });
  await within(section).findByText("--color-accent"); // tokens loaded
  return { api, spy, panel, section };
}

describe("Inspector → Accessibility (#281)", () => {
  it("shows the contrast ratio, AA/AAA, the colours' tokens, name, role and focusability", async () => {
    const { section } = await setup();
    expect(within(section).getByTestId("a11y-ratio").textContent).toMatch(/^5\.\d+:1$/);
    expect(within(section).getByTestId("a11y-aa-normal").textContent).toBe("pass");
    expect(within(section).getByTestId("a11y-text-token").textContent).toContain("--color-accent-contrast");
    expect(within(section).getByTestId("a11y-bg-token").textContent).toContain("--color-accent");
    expect(within(section).getByTestId("a11y-name").textContent).toContain("New invoice");
    expect(within(section).getByTestId("a11y-role").textContent).toContain("button");
    expect(within(section).getByTestId("a11y-focusable").textContent).toContain("focusable (tabindex 0)");
    expect(within(section).queryByTestId("a11y-suggest")).toBeNull();
  });

  it("flags a missing label", async () => {
    const { section } = await setup();
    post(a11yMsg({ name: "", nameFrom: "none", missingLabel: true }));
    expect(within(section).getByTestId("a11y-name").textContent).toContain("Missing label");
  });

  it("offers passing tokens when contrast fails; a suggestion is a pending change for the normal Apply", async () => {
    const { section, panel, api } = await setup();
    post(a11yMsg({ color: "rgb(31, 71, 224)" }));
    const suggest = within(section).getByTestId("a11y-suggest");
    expect(suggest.textContent).toContain("Fails WCAG AA for normal text");
    const btn = within(suggest).getByRole("button", { name: /^text --color-accent-contrast/ });
    fireEvent.click(btn);
    expect(within(panel).getByTestId("inspector-pending").textContent).toBe("1 change previewing");
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect(api.edit.mock.calls[0]![0].prompt).toContain("var(--color-accent-contrast)");
  });

  it("warns in the edit result when an edit makes the element fail contrast", async () => {
    const { panel, spy } = await setup();
    fireEvent.click(within(panel).getByTestId("colour-colour"));
    fireEvent.click(within(panel).getByRole("button", { name: "Colour --color-accent" }));
    // The live preview reports the failing colour: not the "before".
    post(a11yMsg({ color: "rgb(43, 89, 255)" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await screen.findAllByTestId("edit-result");
    // The UI asks for the facts again after the edit; hot reload brings the failing colour.
    await waitFor(() => expect(spy.mock.calls.some((c) => (c[0] as { type: string }).type === "inspa:get-a11y")).toBe(true));
    post(a11yMsg({ color: "rgb(43, 89, 255)" }));
    const guard = await screen.findByTestId("contrast-guard");
    expect(guard.textContent).toMatch(/Contrast dropped 5\.\d+:1 → 1:1 — now fails WCAG AA \(normal text\)/);
  });

  it("does not warn when the edit keeps contrast passing", async () => {
    const { panel } = await setup();
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await screen.findAllByTestId("edit-result");
    post(a11yMsg());
    expect(screen.queryByTestId("contrast-guard")).toBeNull();
  });
});

describe("Focus order (#281)", () => {
  it("toggles tab-order numbers in the app from the canvas toolbar", async () => {
    const { spy } = await setup();
    const toggle = screen.getByTestId("focus-order-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(spy).toHaveBeenLastCalledWith({ type: "inspa:focus-order", version: PROTOCOL_VERSION, on: true }, APP);
    fireEvent.click(toggle);
    expect(spy).toHaveBeenLastCalledWith({ type: "inspa:focus-order", version: PROTOCOL_VERSION, on: false }, APP);
  });
});
