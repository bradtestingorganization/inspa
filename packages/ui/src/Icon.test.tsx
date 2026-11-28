// <Icon> and the action-to-icon map (#1154): every id resolves to a real Lucide export, and the icon
// renders at stroke 1.5, currentColor, aria-hidden, at 16 (default) or 20px.
import { cleanup, render } from "@testing-library/react";
import * as lucide from "lucide-react";
import { afterEach, describe, expect, it } from "vitest";
import { ICON_STROKE, Icon } from "./Icon";
import { ICONS, ICON_NAMES } from "./icons";

afterEach(cleanup);

/** "mouse-pointer-2" -> "MousePointer2", "grid-3x3" -> "Grid3x3" (Lucide's export naming). */
const pascal = (kebab: string) =>
  kebab
    .split("-")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");

const exports = lucide as unknown as Record<string, unknown>;

describe("icons map", () => {
  it.each(ICON_NAMES)("%s resolves to a real Lucide export", (id) => {
    const entry = ICONS[id];
    expect(entry.lucide).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    const exported = exports[pascal(entry.lucide)];
    expect(exported, `lucide-react has no export ${pascal(entry.lucide)} for ${entry.lucide}`).toBeDefined();
    expect(entry.icon).toBe(exported);
  });

  it("covers the icon tools in the UI revamp docs page §6.2 and §7.1", () => {
    const required = {
      select: "mouse-pointer-2",
      design: "move",
      interact: "pointer",
      note: "sticky-note",
      eyedropper: "pipette",
      breakpoints: "columns-3",
      section: "frame",
      "toggle-left-panel": "panel-left",
      "toggle-right-panel": "panel-right",
      recipes: "book-open",
      "add-image": "image-plus",
    } as const;
    for (const [id, name] of Object.entries(required)) {
      expect(ICONS[id as keyof typeof ICONS]?.lucide, id).toBe(name);
    }
    for (const id of [
      "comment",
      "draw",
      "insert",
      "options",
      "zoom-in",
      "zoom-out",
      "zoom-fit",
      "flows",
      "align-left",
      "align-top",
      "distribute-horizontal",
      "distribute-vertical",
      "compare",
    ]) {
      expect(ICON_NAMES).toContain(id);
    }
  });
});

describe("<Icon>", () => {
  const svg = (container: HTMLElement) => container.querySelector("svg") as SVGSVGElement;

  it("renders the mapped icon at 16px, stroke 1.5, currentColor and aria-hidden by default", () => {
    const { container } = render(<Icon name="select" />);
    const el = svg(container);
    expect(el).not.toBeNull();
    expect(el.getAttribute("width")).toBe("16");
    expect(el.getAttribute("height")).toBe("16");
    expect(el.getAttribute("stroke-width")).toBe(String(ICON_STROKE));
    expect(ICON_STROKE).toBe(1.5);
    expect(el.getAttribute("stroke")).toBe("currentColor");
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.getAttribute("data-icon")).toBe("select");
    expect(el.getAttribute("class")).toContain("ip-icon");
    expect(el.getAttribute("class")).toContain("lucide-mouse-pointer-2");
  });

  it("renders at 20px when asked", () => {
    const { container } = render(<Icon name="zoom-in" size={20} />);
    const el = svg(container);
    expect(el.getAttribute("width")).toBe("20");
    expect(el.getAttribute("height")).toBe("20");
    expect(el.getAttribute("stroke-width")).toBe("1.5");
  });

  it("keeps a passed className", () => {
    const { container } = render(<Icon name="note" className="ip-tool-icon" />);
    expect(svg(container).getAttribute("class")).toMatch(/ip-icon ip-tool-icon|ip-tool-icon.*ip-icon|ip-icon.*ip-tool-icon/);
  });

  it("every mapped icon renders an svg", () => {
    for (const id of ICON_NAMES) {
      const { container, unmount } = render(<Icon name={id} />);
      expect(svg(container), id).not.toBeNull();
      unmount();
    }
  });

  it("only allows sizes 16 and 20 (type-level)", () => {
    // @ts-expect-error 24 is not an Icon size
    const bad = <Icon name="select" size={24} />;
    expect(bad).toBeTruthy();
  });
});
