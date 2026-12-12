import { MAX_FONT_BYTES, parseAddFont, parseAssetUpload } from "@inspa/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRequestImages } from "./request.js";

/**
 * #1278: under CI load V8 threw `RangeError: Maximum call stack size exceeded` out of the base64 regexp these readers
 * ran on multi-megabyte uploads, so the routes answered 500 instead of their 400. That never reproduces on a quiet
 * machine, so this stands in for it: any regexp run on a subject over 100k characters throws the same RangeError.
 */
function regexpsOverflowOnBigInput() {
  const exec = RegExp.prototype.exec;
  vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, s: string) {
    if (String(s).length > 100_000) throw new RangeError("Maximum call stack size exceeded");
    return exec.call(this, s);
  });
}

describe("upload readers on megabyte bodies (#1278)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("the stand-in throws what CI threw for the old check", () => {
    regexpsOverflowOnBigInput();
    expect(() => /^[A-Za-z0-9+/]+={0,2}$/.test("A".repeat(200_000))).toThrow(RangeError);
  });

  it("reference images: too large, base64 and in-limit images, with no regexp over the bytes", () => {
    regexpsOverflowOnBigInput();
    const over = Buffer.alloc(4 * 1024 * 1024 + 1).toString("base64");
    expect(() => parseRequestImages([{ mediaType: "image/png", data: over }])).toThrow(/too large .* at most 4 MB/);
    const fits = Buffer.alloc(3 * 1024 * 1024, 7).toString("base64");
    expect(parseRequestImages([{ mediaType: "image/png", data: fits }])).toEqual([{ mediaType: "image/png", data: fits }]);
    expect(() => parseRequestImages([{ mediaType: "image/png", data: `${fits.slice(1)}*` }])).toThrow("images[0].data must be base64");
    expect(() => parseRequestImages([{ mediaType: "image/png", data: "" }])).toThrow("images[0].data must be base64");
  });

  it("assets and fonts: core's readers take a big upload and refuse an oversize one in their own words", () => {
    regexpsOverflowOnBigInput();
    const asset = Buffer.alloc(2 * 1024 * 1024 - 10, 7).toString("base64");
    expect(parseAssetUpload({ mediaType: "image/png", data: asset }).data).toBe(asset);
    expect(() =>
      parseAssetUpload({
        mediaType: "image/png",
        data: Buffer.alloc(3 * 1024 * 1024).toString("base64"),
      }),
    ).toThrow("That file is 3.0 MB; assets can be at most 2.0 MB");
    expect(() => parseAssetUpload({ mediaType: "image/png", data: `${asset.slice(1)}!` })).toThrow("The asset's data must be base64");

    const font = {
      source: "local",
      family: "Big Font",
      mediaType: "font/woff2",
    };
    const data = Buffer.alloc(3 * 1024 * 1024, 7).toString("base64");
    expect(parseAddFont({ ...font, data })).toMatchObject({
      source: "local",
      data,
    });
    expect(() =>
      parseAddFont({
        ...font,
        data: "A".repeat(Math.ceil((MAX_FONT_BYTES * 4) / 3) + 8),
      }),
    ).toThrow("The font file is too large (at most 5 MB)");
    expect(() => parseAddFont({ ...font, data: `${data.slice(1)}!` })).toThrow("data must be base64");
  });
});
