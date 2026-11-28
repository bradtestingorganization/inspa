import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { familyFromFile, fontMediaType, type FontApi } from "./FontLibrary.js";
import { Inspector } from "./Inspector.js";
import type { EditSelection } from "./protocol.js";

afterEach(cleanup);

const TARGET = { src: "src/App.tsx:3:7", component: "App", tag: "h1", label: "<h1>" } as unknown as EditSelection;
const COMPUTED = {
  "font-family": "Geist, ui-sans-serif, sans-serif",
  "font-size": "24px",
  "font-weight": "600",
  "line-height": "36px",
  "letter-spacing": "normal",
  color: "rgb(14, 15, 18)",
};

describe("font library helpers (#341)", () => {
  it("knows font files and suggests a family name", () => {
    expect(fontMediaType("Brand.WOFF2")).toBe("font/woff2");
    expect(fontMediaType("a.otf")).toBe("font/otf");
    expect(fontMediaType("a.png")).toBeUndefined();
    expect(familyFromFile("brand-sans_bold.woff2")).toBe("Brand Sans Bold");
  });
});

describe("Inspector Type section (#341)", () => {
  it("shows each type style as its token and adds a font as a new, pickable token", async () => {
    let tokens = [
      { name: "--font-sans", value: '"Geist", ui-sans-serif, sans-serif', file: "src/tokens.css" },
      { name: "--font-size-xl", value: "24px", file: "src/tokens.css" },
      { name: "--font-weight-semibold", value: "600", file: "src/tokens.css" },
      { name: "--leading-normal", value: "1.5", file: "src/tokens.css" },
      { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
    ];
    const fonts: FontApi = {
      search: vi.fn(async (q: string) => (q.toLowerCase().startsWith("in") ? [{ family: "Inter", category: "sans-serif" as const }] : [])),
      add: vi.fn(async () => {
        tokens = [...tokens, { name: "--font-inter", value: '"Inter", sans-serif', file: "src/tokens.css" }];
        return { family: "Inter", token: "--font-inter", tokensFile: "src/tokens.css", files: ["src/tokens.css"] };
      }),
    };
    const onSet = vi.fn();
    const onFontAdded = vi.fn();
    render(
      <Inspector
        target={TARGET}
        computed={COMPUTED}
        loadTokens={async () => ({ tokens })}
        changes={[]}
        onSet={onSet}
        onApply={() => {}}
        onDiscard={() => {}}
        fonts={fonts}
        onFontAdded={onFontAdded}
      />,
    );
    expect(screen.getByRole("heading", { name: "Type" })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("token-font-family").textContent).toBe("--font-sans"));
    expect(screen.getByTestId("token-font-size").textContent).toBe("--font-size-xl");
    expect(screen.getByTestId("token-font-weight").textContent).toBe("--font-weight-semibold");
    expect(screen.getByTestId("token-line-height").textContent).toBe("--leading-normal");
    expect(screen.getByTestId("token-color").textContent).toBe("--color-ink");

    fireEvent.click(screen.getByRole("button", { name: "Add font…" }));
    const lib = screen.getByRole("group", { name: "Font library" });
    expect(within(lib).getByTestId("font-ds-note").textContent).toMatch(/Design-system change/);
    fireEvent.change(within(lib).getByLabelText("Search Google Fonts"), { target: { value: "inter" } });
    fireEvent.click(await within(lib).findByRole("button", { name: "Add Inter" }));
    await waitFor(() => expect(onFontAdded).toHaveBeenCalled());
    expect(fonts.add).toHaveBeenCalledWith({ source: "google", family: "Inter", category: "sans-serif" });
    expect(onSet).toHaveBeenCalledWith("font-family", { prop: "font-family", value: "var(--font-inter)", token: "--font-inter" });
    expect(screen.getByTestId("font-added").textContent).toContain("--font-inter");
    // Tokens reload: the new font is pickable (in the Family token menu-select).
    fireEvent.click(screen.getByTestId("token-select-font-family"));
    await waitFor(() => expect(screen.getByRole("button", { name: "--font-inter" })).toBeTruthy());
  });
});
