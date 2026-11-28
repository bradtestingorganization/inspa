// Token edits per mode (competitor audit #5): the shared module and the API passthrough.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "./api.js";
import { editToken, endTokenModePreview, previewTokenMode, tokenModeColumns, wireTokenEdits } from "./tokenEdits.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let unwire: (() => void) | undefined;
afterEach(() => {
  unwire?.();
  unwire = undefined;
});

describe("tokenModeColumns", () => {
  it("Light (base) | Dark for a token with a dark value", () => {
    expect(tokenModeColumns({ value: "#fff", themes: { dark: "#111" } })).toEqual([
      { mode: "base", label: "Light", value: "#fff", declared: true, theme: "light" },
      { mode: "dark", label: "Dark", value: "#111", declared: true, theme: "dark" },
    ]);
  });

  it("adds the app's themes the token inherits, and none without themes", () => {
    expect(tokenModeColumns({ value: "8px" })).toEqual([]);
    expect(tokenModeColumns({ value: "#000" }, ["light", "dark"])).toEqual([
      { mode: "base", label: "Light", value: "#000", declared: true, theme: "light" },
      { mode: "dark", label: "Dark", value: "#000", declared: false, theme: "dark" },
    ]);
  });

  it("calls the base Default when the token has its own light value", () => {
    expect(tokenModeColumns({ value: "gray", themes: { light: "white", dark: "black" } }).map((c) => [c.mode, c.label])).toEqual([
      ["base", "Default"],
      ["light", "Light"],
      ["dark", "Dark"],
    ]);
  });
});

describe("editToken: POST /api/tokens/value with the mode", () => {
  it("sends mode, returns what changed, then runs the wired refresh", async () => {
    const f = vi.fn(async () => json(200, { ok: true, tokensFile: "src/tokens.css", previous: "#111", mode: "dark", files: ["src/tokens.css"] }));
    const api = createApi("", f as unknown as typeof fetch);
    const after = vi.fn();
    unwire = wireTokenEdits({ api, after });
    await expect(editToken({ name: "--color-bg", value: "#222", mode: "dark" })).resolves.toEqual({
      tokensFile: "src/tokens.css",
      previous: "#111",
      mode: "dark",
      files: ["src/tokens.css"],
    });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/tokens/value");
    expect(JSON.parse(init.body as string)).toEqual({ name: "--color-bg", value: "#222", mode: "dark" });
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("without a mode sends the pre-mode body; a refusal rejects with the server's reason", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(200, { ok: true, tokensFile: "src/tokens.css", previous: "#111" }))
      .mockResolvedValueOnce(json(422, { ok: false, reason: "no-mode", error: "no dark block" }));
    const api = createApi("", f as unknown as typeof fetch);
    await editToken({ name: "--a", value: "#222" }, api);
    expect(JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ name: "--a", value: "#222" });
    await expect(editToken({ name: "--a", value: "#222", mode: "dark" }, api)).rejects.toThrow("no dark block");
  });

  it("getTokens keeps each token's themes", async () => {
    const f = vi.fn(async () =>
      json(200, { files: ["a.css"], tokens: [{ name: "--bg", value: "#fff", file: "a.css", themes: { dark: "#000", bad: 3 } }] }),
    );
    const api = createApi("", f as unknown as typeof fetch);
    expect((await api.getTokens!()).tokens).toEqual([{ name: "--bg", value: "#fff", file: "a.css", themes: { dark: "#000" } }]);
  });

  it("getTokenModes reads where each mode is declared", async () => {
    const f = vi.fn(async () => json(200, { name: "--bg", modes: [{ mode: "dark", value: "#000", file: "a.css", line: 9 }, { mode: 1 }] }));
    const api = createApi("", f as unknown as typeof fetch);
    expect(await api.getTokenModes!("--bg")).toEqual([{ mode: "dark", value: "#000", file: "a.css", line: 9 }]);
    expect(f).toHaveBeenCalledWith("/api/tokens/modes?name=--bg", undefined);
  });
});

describe("previewTokenMode: the mode's theme is forced on the canvas, then restored", () => {
  it("forces dark while previewing dark, and puts back the theme forced before", () => {
    let theme: string | null = null;
    const forceTheme = vi.fn((t: string | null) => {
      theme = t;
    });
    const preview = vi.fn();
    unwire = wireTokenEdits({ api: {}, preview, forceTheme, theme: () => theme });
    previewTokenMode("--bg", "#222", { theme: "dark" });
    expect(forceTheme).toHaveBeenLastCalledWith("dark");
    expect(preview).toHaveBeenLastCalledWith("--bg", "#222");
    previewTokenMode("--bg", "#eee", { theme: "light" });
    expect(forceTheme).toHaveBeenLastCalledWith("light");
    endTokenModePreview("--bg");
    expect(preview).toHaveBeenLastCalledWith("--bg", null);
    expect(forceTheme).toHaveBeenLastCalledWith(null);
    expect(theme).toBeNull();
  });
});
