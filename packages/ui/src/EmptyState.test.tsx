// EmptyState and InlineError (#1153): the one empty pattern and one error pattern every panel will use (#907).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyState, InlineError } from "./EmptyState.js";

afterEach(cleanup);

/** axe in jsdom: jsdom has no layout or computed colours, so colour-contrast is checked from the tokens below. */
async function violations(node: Element) {
  const result = await axe.run(node, { rules: { "color-contrast": { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.help}`);
}

describe("EmptyState", () => {
  it("renders the title, line and action", () => {
    render(
      <EmptyState
        title="No components yet"
        line="Pick an element on the page to start."
        action={<button type="button">Pick an element</button>}
      />,
    );
    expect(screen.getByText("No components yet")).toHaveProperty("className", "ip-state-title");
    expect(screen.getByText("Pick an element on the page to start.")).toHaveProperty("className", "ip-state-line");
    expect(screen.getByRole("button", { name: "Pick an element" })).toBeTruthy();
  });

  it("renders only the title when line, action and icon are left out", () => {
    const { container } = render(<EmptyState title="Nothing here" />);
    const root = container.firstElementChild!;
    expect(root.className).toBe("ip-state ip-state-empty");
    expect(root.children).toHaveLength(1);
    expect(root.querySelector(".ip-state-line, .ip-state-action, .ip-state-icon")).toBeNull();
  });

  it("draws the pixel empty icon for icon=\"empty\", hidden from assistive tech", () => {
    render(<EmptyState icon="empty" title="No tokens" />);
    const icon = screen.getByTestId("empty-state-pixel");
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.className).toContain("ip-state-pixel-empty");
  });

  it("renders a custom icon node as decorative", () => {
    const { container } = render(<EmptyState icon={<svg data-testid="custom" />} title="Empty" />);
    expect(screen.getByTestId("custom").parentElement!.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector(".ip-state-pixel-empty")).toBeNull();
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <main>
        <EmptyState icon="empty" title="No pages" line="Add a route to see it here." action={<button type="button">Add page</button>} />
      </main>,
    );
    expect(await violations(container)).toEqual([]);
  });
});

describe("InlineError", () => {
  it("announces the message with role=alert", () => {
    render(<InlineError message="Couldn't load tokens." onRetry={() => {}} />);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load tokens.");
  });

  it("Retry calls onRetry", () => {
    const onRetry = vi.fn();
    render(<InlineError message="Couldn't load tokens." onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("keeps focus order: Retry follows the content before it, takes no tabindex and does not grab focus", () => {
    render(
      <div>
        <button type="button">Before</button>
        <InlineError message="Failed." onRetry={() => {}} retryLabel="Try again" />
        <button type="button">After</button>
      </div>,
    );
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry.hasAttribute("tabindex")).toBe(false);
    expect(document.activeElement).not.toBe(retry);
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    expect(buttons).toEqual(["Before", "Try again", "After"]);
    expect(retry.getAttribute("type")).toBe("button");
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <main>
        <InlineError message="Couldn't reach the dev server." onRetry={() => {}} />
      </main>,
    );
    expect(await violations(container)).toEqual([]);
  });
});

// Parses the CSS itself: vitest stubs CSS imports to an empty string.
const here = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(here, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("states.css (#1153)", () => {
  const css = read("states.css");

  it("uses tokens only: no raw colours, and every px size but the 1px hairline comes from a token", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(rgb|rgba|hsl|hsla|oklch)\(/i);
    expect(css.replace(/\b1px solid\b/g, "")).not.toMatch(/\d+px/);
    expect(css).not.toMatch(/--ip-gray-/);
  });

  it("sets title 13/600 and line 12/400 in --ip-text-2, centred in the panel", () => {
    expect(css).toMatch(/\.ip-state-title\s*\{[^}]*font-size:\s*var\(--ip-fs-md\);[^}]*font-weight:\s*600/);
    expect(css).toMatch(/\.ip-state-line,[^{]*\{[^}]*font-size:\s*var\(--ip-fs-sm\);[^}]*font-weight:\s*400;[^}]*color:\s*var\(--ip-text-2\)/);
    expect(css).toMatch(/\.ip-state\s*\{[^}]*align-items:\s*center;[^}]*justify-content:\s*center/);
  });

  it("styles Retry as a kit secondary button (kit.css), not a one-off", () => {
    const kit = read("kit.css");
    expect(kit).toMatch(/\.ip-state-retry \{\n\s*display: inline-flex/);
    expect(kit).toMatch(/\.ip-state-retry\):not\(:disabled, \[aria-disabled="true"\]\):hover/);
    expect(kit).toMatch(/\.ip-state-retry,[\s\S]*?\):focus-visible:focus-visible/);
  });

  it("masks the pixel empty icon from assets/pixel/empty.svg", () => {
    expect(css).toContain('url("./assets/pixel/empty.svg")');
  });

  // AA (4.5:1) for every text colour the states use, on the panel grounds, light and dark.
  const tokens = read("tokens.css");
  function block(from: number): string {
    const open = tokens.indexOf("{", from);
    let depth = 0;
    for (let i = open; i < tokens.length; i++) {
      if (tokens[i] === "{") depth++;
      else if (tokens[i] === "}" && --depth === 0) return tokens.slice(open + 1, i);
    }
    throw new Error("unbalanced braces in tokens.css");
  }
  const decls = (body: string) => new Map([...body.matchAll(/(--ip-[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
  const light = decls(block(tokens.search(/^:root\s*\{/m)));
  const media = block(tokens.indexOf("@media (prefers-color-scheme: dark)"));
  const dark = new Map([...light, ...decls(media.slice(media.indexOf(":root")))]);
  function hex(name: string, vars: Map<string, string>): string {
    let v = vars.get(name)!;
    for (let i = 0; i < 10 && /^var\(/.test(v); i++) v = vars.get(/^var\((--[\w-]+)\)$/.exec(v)![1]!)!;
    return v;
  }
  function lum(h: string): number {
    const n = h.replace("#", "");
    const full = n.length === 3 ? [...n].map((c) => c + c).join("") : n;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  }
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x! + 0.05) / (y! + 0.05);
  };
  for (const [theme, vars] of Object.entries({ light, dark })) {
    for (const fg of ["--ip-text", "--ip-text-2", "--ip-danger"]) {
      for (const bg of ["--ip-bg", "--ip-bg-raised"]) {
        it(`${fg} on ${bg} is AA in ${theme}`, () => {
          const [f, g] = [hex(fg, vars), hex(bg, vars)];
          expect(f, `${fg} must be a hex colour`).toMatch(/^#[0-9a-f]{3,6}$/i);
          expect(g, `${bg} must be a hex colour`).toMatch(/^#[0-9a-f]{3,6}$/i);
          expect(ratio(f, g)).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }
});
