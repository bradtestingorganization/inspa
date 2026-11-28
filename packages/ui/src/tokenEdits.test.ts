import { describe, expect, it, vi } from "vitest";
import { editorFor } from "./TokenNodeEditor.js";
import { activeMode, formatLength, keepProblem, keepToken, MODES_EDITABLE, modeValue, parseLength, previewEverywhere, previewMessage } from "./tokenEdits.js";

const brand = { name: "--color-brand", value: "#3355ff", file: "src/tokens.css", themes: { dark: "#88aaff" } };

describe("token edits from the Design system canvas", () => {
  it("edits the mode the app shows when the token has one, else the base value", () => {
    expect(activeMode(brand, "dark")).toBe("dark");
    expect(activeMode(brand, "sepia")).toBe("default");
    expect(activeMode({}, "dark")).toBe("default");
    expect(modeValue(brand, "dark")).toBe("#88aaff");
    expect(modeValue(brand, "default")).toBe("#3355ff");
  });

  it("keeps a new base value through the token edit API, once", async () => {
    const setTokenValue = vi.fn(async () => ({}));
    await keepToken({ setTokenValue }, brand, "default", " #ff0000 ");
    expect(setTokenValue).toHaveBeenCalledWith("--color-brand", "#ff0000");
  });

  it("keeps a dark value through the token edit API with its mode (competitor audit #5)", async () => {
    expect(MODES_EDITABLE).toBe(true);
    const setTokenValue = vi.fn(async () => ({}));
    expect(keepProblem(brand, "dark", "#000")).toBeNull();
    await keepToken({ setTokenValue }, brand, "dark", " #000 ");
    expect(setTokenValue).toHaveBeenCalledWith("--color-brand", "#000", "dark");
    expect(keepProblem(brand, "dark", "#88aaff")).toMatch(/its value now/);
  });

  it("never writes an unchanged value, or nothing", async () => {
    const setTokenValue = vi.fn(async () => ({}));
    expect(keepProblem(brand, "default", "#3355ff")).toMatch(/its value now/);
    expect(keepProblem(brand, "default", " ")).toMatch(/Type a value/);
    expect(setTokenValue).not.toHaveBeenCalled();
    await expect(keepToken({}, brand, "default", "#000")).rejects.toThrow(/can't change/);
  });

  it("previews in every app frame with the Edit a token message, and ends the preview with null", () => {
    const root = document.createElement("div");
    const a = document.createElement("iframe");
    const b = document.createElement("iframe");
    root.append(a, b);
    document.body.append(root);
    const posts: unknown[] = [];
    for (const f of [a, b]) vi.spyOn(f.contentWindow!, "postMessage").mockImplementation((m: unknown) => void posts.push(m));
    expect(previewEverywhere("--space-2", "12px", root)).toBe(2);
    expect(posts[0]).toEqual(previewMessage("--space-2", "12px"));
    expect(posts[0]).toMatchObject({ type: "inspa:token-preview", value: "12px" });
    previewEverywhere("--space-2", null, root);
    expect(posts[2]).toMatchObject({ value: null });
    root.remove();
  });

  it("reads and writes lengths, keeping the unit", () => {
    expect(parseLength("1.5rem")).toEqual({ n: 1.5, unit: "rem" });
    expect(parseLength("0")).toEqual({ n: 0, unit: "px" });
    expect(parseLength("calc(1px + 2px)")).toBeNull();
    expect(formatLength({ n: 12, unit: "px" })).toBe("12px");
  });

  it("gives each token node kind its editor", () => {
    expect(editorFor("color", { name: "--c" }, "#fff")).toBe("color");
    expect(editorFor("spacing", { name: "--space-2" }, "8px")).toBe("length");
    expect(editorFor("radius", { name: "--radius" }, "calc(2px * 2)")).toBe("text");
    expect(editorFor("shadow", { name: "--shadow" }, "0 1px 2px #000")).toBe("shadow");
    expect(editorFor("type", { name: "--font-weight-bold" }, "700")).toBe("weight");
    expect(editorFor("type", { name: "--font-size-lg" }, "20px")).toBe("length");
    expect(editorFor("type", { name: "--leading-lg" }, "1.4")).toBe("unitless");
  });
});
