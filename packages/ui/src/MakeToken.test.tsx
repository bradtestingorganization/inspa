import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Inspector } from "./Inspector.js";
import { MakeToken, suggestTokenName, tokenNameError, type MakeTokenApi } from "./MakeToken.js";
import type { EditSelection, StyleChange } from "./protocol.js";

afterEach(cleanup);

const TARGET = { src: "src/App.tsx:3:7", component: "App", tag: "h1", label: "<h1>" } as unknown as EditSelection;
const COMPUTED = { color: "rgb(14, 15, 18)", padding: "8px" };
const TOKENS = [
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--color-ff3366", value: "#ff3366", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
];

describe("Make token helpers (#409)", () => {
  it("suggests a free name from the kind and value", () => {
    expect(suggestTokenName("color", "#FF3366", [])).toBe("--color-ff3366");
    expect(suggestTokenName("color", "#ff3366", TOKENS)).toBe("--color-ff3366-2");
    expect(suggestTokenName("spacing", "13px", TOKENS)).toBe("--space-13");
    expect(suggestTokenName("line-height", "1.5", [])).toBe("--line-height-1-5");
    expect(suggestTokenName("opacity", ".85", [])).toBe("--opacity-0-85");
    expect(suggestTokenName("color", "rgb(1 2 3)", [])).toBe("--color-new");
    expect(suggestTokenName("whatever", "x", [])).toBe("--token-new");
  });

  it("validates the name like the server, including duplicates", () => {
    expect(tokenNameError("color-x", TOKENS)).toMatch(/starts with --/);
    expect(tokenNameError("--color x", TOKENS)).toMatch(/letters, digits/);
    expect(tokenNameError("--color-ink", TOKENS)).toBe("The design system already has --color-ink");
    expect(tokenNameError(" --color-brand-2 ", TOKENS)).toBeNull();
  });
});

function api(over: Partial<MakeTokenApi> = {}): MakeTokenApi {
  return {
    check: vi.fn(async () => ({ tokensFile: "src/tokens.css" })),
    make: vi.fn(async () => true),
    ...over,
  };
}

describe("Make token form (#409)", () => {
  it("opens from the off-system badge, prefilled, validates the name and makes the token", async () => {
    const make = api();
    const changes: StyleChange[] = [{ prop: "color", value: "#ff3366", offSystem: true }];
    render(
      <Inspector
        target={TARGET}
        computed={COMPUTED}
        loadTokens={async () => ({ tokens: TOKENS })}
        changes={changes}
        onSet={() => {}}
        onApply={() => {}}
        onDiscard={() => {}}
        makeToken={make}
      />,
    );
    const badge = await screen.findByTestId("off-color");
    await waitFor(() => expect(within(badge).getByRole("button", { name: "Make token" })).toBeTruthy());
    fireEvent.click(within(badge).getByRole("button", { name: "Make token" }));

    const form = screen.getByTestId("make-token-color");
    const input = within(form).getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe("--color-ff3366-2");
    await waitFor(() => expect(within(form).getByRole("status").textContent).toContain("to src/tokens.css"));
    const submit = within(form).getByRole("button", { name: "Make token and apply" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);

    // A name already in the design system is refused before anything is sent.
    fireEvent.change(input, { target: { value: "--color-ink" } });
    expect(within(form).getByRole("status").textContent).toBe("The design system already has --color-ink");
    expect(submit.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "--color-brand-2" } });
    fireEvent.click(submit);
    await waitFor(() => expect(make.make).toHaveBeenCalledWith({ prop: "color", kind: "color", name: "--color-brand-2", value: "#ff3366" }));
    await waitFor(() => expect(screen.queryByTestId("make-token-color")).toBeNull());
  });

  it("has no Make token without the API, or for a token value", async () => {
    const { rerender } = render(
      <Inspector
        target={TARGET}
        computed={COMPUTED}
        loadTokens={async () => ({ tokens: TOKENS })}
        changes={[{ prop: "color", value: "#ff3366", offSystem: true }]}
        onSet={() => {}}
        onApply={() => {}}
        onDiscard={() => {}}
      />,
    );
    const badge = await screen.findByTestId("off-color");
    expect(within(badge).queryByRole("button", { name: "Make token" })).toBeNull();
    rerender(
      <Inspector
        target={TARGET}
        computed={COMPUTED}
        loadTokens={async () => ({ tokens: TOKENS })}
        changes={[{ prop: "color", value: "var(--color-ink)", token: "--color-ink" }]}
        onSet={() => {}}
        onApply={() => {}}
        onDiscard={() => {}}
        makeToken={api()}
      />,
    );
    await waitFor(() => expect(screen.queryByTestId("off-color")).toBeNull());
  });

  it("says clearly when there is no tokens file, and can't submit", async () => {
    const make = api({ check: vi.fn(async () => Promise.reject(new Error("Making a token needs a CSS tokens file (tokens.css, …). Nothing was written."))) });
    render(<MakeToken prop="padding" kind="spacing" value="13px" tokens={TOKENS} api={make} onClose={() => {}} />);
    const form = screen.getByTestId("make-token-padding");
    expect((within(form).getByRole("textbox") as HTMLInputElement).value).toBe("--space-13");
    await waitFor(() => expect(within(form).getByRole("status").textContent).toMatch(/needs a CSS tokens file/));
    const submit = within(form).getByRole("button", { name: "Make token and apply" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.submit(form);
    expect(make.make).not.toHaveBeenCalled();
  });

  it("shows a server refusal in the form and stays open", async () => {
    const onClose = vi.fn();
    const make = api({ make: vi.fn(async () => Promise.reject(new Error("The design system already has --space-13"))) });
    render(<MakeToken prop="padding" kind="spacing" value="13px" tokens={TOKENS} api={make} onClose={onClose} />);
    const form = screen.getByTestId("make-token-padding");
    await waitFor(() => expect(within(form).getByRole("status").textContent).toContain("src/tokens.css"));
    fireEvent.click(within(form).getByRole("button", { name: "Make token and apply" }));
    expect((await within(form).findByRole("alert")).textContent).toBe("The design system already has --space-13");
    expect(onClose).not.toHaveBeenCalled();
  });
});
