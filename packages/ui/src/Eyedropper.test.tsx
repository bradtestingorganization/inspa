import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Eyedropper } from "./Eyedropper.js";
import { PROTOCOL_VERSION, type ColorSample, type StyleChange, type UiToOverlayMessage } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const TOKENS = [
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--color-success-bg", value: "#e3f6ec", file: "src/tokens.css" },
  { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
];
const PILL: ColorSample = {
  src: "src/StatusPill.tsx:16:10",
  component: "StatusPill",
  tag: "span",
  label: "<StatusPill> src/StatusPill.tsx:16",
  text: "rgb(14, 15, 18)",
  background: "rgb(227, 246, 236)",
  border: "",
};

function sample(event: "hover" | "pick" | "cancel", s: ColorSample | null, origin = APP) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:eyedropper-sample", version: PROTOCOL_VERSION, event, sample: s }, origin }));
  });
}

function setup(target: string | null = "<Button> src/Page.tsx:12") {
  const sent: UiToOverlayMessage[] = [];
  const onUse = vi.fn<(c: StyleChange) => void>();
  const onClose = vi.fn();
  const utils = render(
    <Eyedropper appOrigin={APP} broadcast={(m) => sent.push(m)} loadTokens={() => Promise.resolve({ tokens: TOKENS })} target={target} onUse={onUse} onClose={onClose} />,
  );
  return { sent, onUse, onClose, ...utils };
}

describe("Eyedropper panel (#382)", () => {
  it("turns pick mode on, shows hover colours with tokens, picks, and sets the token on the chosen property", async () => {
    const { sent, onUse, unmount } = setup();
    expect(sent).toContainEqual({ type: "inspa:eyedropper", version: PROTOCOL_VERSION, on: true });
    await act(async () => {});
    sample("hover", PILL);
    sample("hover", { ...PILL, background: "rgb(1, 1, 1)" }, "http://evil.test"); // ignored
    const rows = await screen.findByTestId("eyedropper-hover");
    expect(rows.querySelector('[data-role="background"]')!.textContent).toContain("--color-success-bg");
    expect(rows.querySelector('[data-role="text"]')!.textContent).toContain("--color-ink");
    expect(rows.querySelector('[data-role="border"]')!.textContent).toContain("no border");

    sample("pick", PILL);
    expect(sent.at(-1)).toEqual({ type: "inspa:eyedropper", version: PROTOCOL_VERSION, on: false });
    const use = screen.getByTestId("eyedropper-use");
    expect(use.textContent).toBe("Set background-color: --color-success-bg");
    // Put the pill's background on the selection's text colour instead.
    fireEvent.click(screen.getByRole("radio", { name: /^Text$/ }));
    expect(use.textContent).toBe("Set color: --color-success-bg");
    fireEvent.click(use);
    expect(onUse).toHaveBeenCalledWith({ prop: "color", value: "var(--color-success-bg)", token: "--color-success-bg" });
    unmount();
    expect(sent.at(-1)).toMatchObject({ type: "inspa:eyedropper", on: false });
  });

  it("off-token picks default to the nearest token and offer the raw value, marked off-system", async () => {
    const { onUse } = setup();
    await act(async () => {});
    sample("pick", { ...PILL, background: "rgb(40, 90, 250)" });
    const use = await screen.findByTestId("eyedropper-use");
    expect(use.textContent).toBe("Set background-color: --color-accent");
    const raw = screen.getByRole("radio", { name: /Use raw value/ });
    expect(raw.closest("label")!.textContent).toContain("off-system");
    fireEvent.click(raw);
    expect(use.textContent).toBe("Set background-color: #285afa");
    fireEvent.click(use);
    expect(onUse).toHaveBeenCalledWith({ prop: "background-color", value: "#285afa", offSystem: true });
  });

  it("Esc leaves pick mode and closes when nothing was picked; the canvas's own Esc does too", async () => {
    const first = setup();
    await act(async () => {});
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(esc);
    });
    expect(esc.defaultPrevented).toBe(true); // App's own Esc (clear selection) skips it
    expect(first.onClose).toHaveBeenCalled();
    expect(first.sent.at(-1)).toMatchObject({ type: "inspa:eyedropper", on: false });
    first.unmount();

    const second = setup();
    await act(async () => {});
    sample("cancel", null);
    expect(second.onClose).toHaveBeenCalled();
    expect(second.onUse).not.toHaveBeenCalled();
  });

  it("Set is disabled with nothing selected", async () => {
    setup(null);
    await act(async () => {});
    sample("pick", PILL);
    await waitFor(() => expect(screen.getByTestId("eyedropper-use")).toHaveProperty("disabled", true));
    expect(screen.getByTestId("eyedropper-pick").textContent).toContain("Select an element");
  });
});
