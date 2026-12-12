import { afterEach, describe, expect, it, vi } from "vitest";
import { addFontCommand, addScratchImageCommand, base64Bytes, base64Of, isBase64, runEditCommand } from "./index.js";

/** The pattern every upload check used before #1278: kept here only to show the two agree. */
const OLD = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Under CI load V8 threw `RangeError: Maximum call stack size exceeded` out of a regexp run on a multi-megabyte base64
 * string (zod's regex check, #1278). That never reproduces on a quiet machine, so this stands in for it: any regexp run
 * on a subject over 100k characters throws the same RangeError. A check that still runs one on a big upload fails here.
 */
function regexpsOverflowOnBigInput() {
  const exec = RegExp.prototype.exec;
  vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, s: string) {
    if (String(s).length > 100_000) throw new RangeError("Maximum call stack size exceeded");
    return exec.call(this, s);
  });
}

/** Every issue message in a zod error, a union's inner ones included (`Invalid input` hides them). */
const messages = (error: { issues: unknown } | undefined) => JSON.stringify(error?.issues);

describe("base64 checks (#1278)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("accepts the same strings as /^[A-Za-z0-9+/]+={0,2}$/", () => {
    const cases = ["", "=", "==", "A", "A=", "A==", "A===", "=A", "A=A", "AA\n", "\nAA", "AB+/", "ab-_", "AA AA", "data:image/png;base64,AAAA"];
    const all = Array.from({ length: 128 }, (_, c) => String.fromCharCode(c));
    for (const s of [...cases, ...all, ...all.map((c) => `AA${c}A`), ...all.map((c) => `AA${c}=`), "é", "AAé="]) {
      expect(isBase64(s), JSON.stringify(s)).toBe(OLD.test(s));
    }
  });

  it("counts decoded bytes with the padding off", () => {
    expect(base64Bytes("")).toBe(0);
    expect(base64Bytes("AAAA")).toBe(3);
    expect(base64Bytes("AAA=")).toBe(2);
    expect(base64Bytes("AA==")).toBe(1);
  });

  it("checks megabyte uploads without a regexp: size first, then the alphabet", () => {
    regexpsOverflowOnBigInput();
    const big = "A".repeat(Math.ceil((4 * 1024 * 1024 + 3) / 3) * 4);
    // The stand-in does what CI did to the old check.
    expect(() => OLD.test(big)).toThrow(RangeError);

    const selection = { src: "src/App.tsx:1:1", component: "App" };
    const edit = (data: string) =>
      runEditCommand.request.safeParse({
        selection,
        prompt: "x",
        images: [{ mediaType: "image/png", data }],
      });
    const over = edit(big);
    expect(over.success).toBe(false);
    expect(messages(over.error)).toContain("at most 4 MB");
    const fits = "A".repeat(4 * 1024 * 1024);
    expect(edit(fits).success, "a 3 MB image").toBe(true);
    expect(messages(edit(`${fits.slice(1)}*`).error)).toContain("base64, no data: prefix");

    const asset = (data: string) =>
      runEditCommand.request.safeParse({
        selection,
        prompt: "x",
        asset: { mediaType: "image/svg+xml", data },
      });
    expect(messages(asset("A".repeat(2_800_000)).error)).toContain("at most 2 MB");
    expect(asset("A".repeat(2_000_000)).success).toBe(true);

    const scratch = (data: string) => addScratchImageCommand.request.safeParse({ data });
    expect(messages(scratch("A".repeat(12_000_000)).error)).toContain("at most 8 MB");
    expect(scratch("A".repeat(8_000_000)).success).toBe(true);

    const font = (data: string) =>
      addFontCommand.request.safeParse({
        source: "local",
        family: "Big Font",
        mediaType: "font/woff2",
        data,
      });
    expect(messages(font("A".repeat(8_000_000)).error)).toContain("at most 5 MB");
    expect(font("A".repeat(4 * 1024 * 1024)).success, "a 3 MiB font").toBe(true);

    expect(base64Of(1024 * 1024).safeParse(`${"A".repeat(200_000)}!`).success).toBe(false);
  });
});
