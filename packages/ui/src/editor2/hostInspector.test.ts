// IN-13's write, host side (#547, #312): a refusal the agent can take becomes a run, but "unchanged" (the source already
// has that value, e.g. the token picker's current token) is done: no run, no error.
import type { DesignWrite } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api.js";
import { writeDesign } from "./hostInspector.js";
import { PROMPT_EVENT } from "./hostRuns.js";

const REQ: DesignWrite = {
  src: "src/components/StatusPill.tsx:3:10",
  name: "StatusPill",
  isComponent: true,
  changes: [{ prop: "background-color", value: "var(--color-danger)", from: "rgb(180, 35, 24)", token: "--color-danger" }],
};

function runs() {
  const seen: unknown[] = [];
  const on = (e: Event) => seen.push((e as CustomEvent).detail);
  window.addEventListener(PROMPT_EVENT, on);
  return { seen, stop: () => window.removeEventListener(PROMPT_EVENT, on) };
}

let watch: ReturnType<typeof runs> | null = null;
afterEach(() => {
  watch?.stop();
  watch = null;
});

describe("writeDesign", () => {
  it("an unchanged write (CSS) is done: resolves true and starts no run", async () => {
    watch = runs();
    const styleEdit = vi.fn().mockRejectedValue(new ApiError("background-color is already var(--color-danger).", 409, "unchanged"));
    await expect(writeDesign({ styleEdit } as never, "CSS", REQ)).resolves.toBe(true);
    expect(styleEdit).toHaveBeenCalledOnce();
    expect(watch.seen).toHaveLength(0);
  });

  it("an unchanged write (Tailwind) is done: resolves true and starts no run", async () => {
    watch = runs();
    const tailwindEdit = vi.fn().mockRejectedValue(new ApiError("The element already has those classes.", 409, "unchanged"));
    await expect(writeDesign({ tailwindEdit } as never, "Tailwind v4", REQ)).resolves.toBe(true);
    expect(tailwindEdit).toHaveBeenCalledOnce();
    expect(watch.seen).toHaveLength(0);
  });

  it("a refusal the agent can take (shared class) still goes to the agent", async () => {
    watch = runs();
    const styleEdit = vi.fn().mockRejectedValue(new ApiError("That class is shared.", 409, "shared"));
    await expect(writeDesign({ styleEdit } as never, "CSS", REQ)).resolves.toBe(true);
    expect(watch.seen).toHaveLength(1);
  });

  it("any other refusal rejects", async () => {
    watch = runs();
    const styleEdit = vi.fn().mockRejectedValue(new ApiError("Busy.", 409, "busy"));
    await expect(writeDesign({ styleEdit } as never, "CSS", REQ)).rejects.toThrow("Busy.");
    expect(watch.seen).toHaveLength(0);
  });
});
