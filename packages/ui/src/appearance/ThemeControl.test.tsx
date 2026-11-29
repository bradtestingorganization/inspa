// The two theme controls (#249): Settings > Appearance (ThemeControl) and the main menu's (TopBar's ThemeChoice) are
// faces of one store, the kit's kit/appearance.ts, so a pick in either is what the other opens on.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { getTheme, setTheme } from "../kit/index.js";
import { ThemeChoice } from "../shell/TopBar.js";
import { ThemeControl } from "./ThemeControl.js";

afterEach(cleanup);
afterEach(() => {
  setTheme("system");
  localStorage.removeItem("inspa:chrome-theme");
});

describe("theme controls share the kit's store (#249)", () => {
  it("the main menu's choice writes the kit theme, and Settings opens on it", () => {
    render(<ThemeChoice />);
    fireEvent.click(screen.getByTestId("chrome-theme-dark"));
    expect(getTheme()).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem("inspa:chrome-theme")).toBe("dark");
    cleanup();

    render(<ThemeControl />);
    const group = screen.getByRole("group", { name: "Theme" });
    expect(within(group).getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(group).getByRole("button", { name: "System" }));
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    cleanup();

    render(<ThemeChoice />);
    expect(screen.getByTestId("chrome-theme-system").getAttribute("aria-pressed")).toBe("true");
  });
});
