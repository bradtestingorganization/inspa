import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";
import { SCRATCH_IMAGE_MAX_BYTES, ScratchImageNameSchema } from "./scratch-images.js";

/** The answers below are shaped as cli `routes/scratch-images.ts` and core `scratch-images.ts` build them. */
const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

/** A PNG's first bytes, in base64. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");

describe("Scratch image commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("POST", "/api/scratch/images")?.name).toBe("canvas.addScratchImage");
    expect(findCommand("GET", "/api/scratch/images/0123456789abcdef.png")?.name).toBe("canvas.scratchImage");
    expect(findCommand("HEAD", "/api/scratch/images/0123456789abcdef.png")?.name).toBe("canvas.scratchImage");
    expect(findCommand("GET", "/api/scratch/images"), "405").toBeUndefined();
    expect(findCommand("POST", "/api/scratch/images/0123456789abcdef.png"), "405").toBeUndefined();
    expect(findCommand("GET", "/api/scratch/images/")).toBeUndefined();
  });

  it("check storing one", () => {
    const add = cmd("POST", "/api/scratch/images");
    expect(add.request.safeParse({ data: PNG }).success).toBe(true);
    expect(add.request.safeParse({}).success, "data is required").toBe(false);
    expect(add.request.safeParse({ data: 3 }).success).toBe(false);
    expect(add.request.safeParse({ data: `data:image/png;base64,${PNG}` }).success, "no data: prefix").toBe(false);
    const tooBig = "A".repeat(Math.ceil(((SCRATCH_IMAGE_MAX_BYTES + 3) * 4) / 3));
    expect(add.request.safeParse({ data: tooBig }).success, "8 MB at most").toBe(false);
    expect(add.response.safeParse({ name: "0123456789abcdef.png" }).success).toBe(true);
    expect(add.response.safeParse({ name: "0123456789abcdef.svg" }).success).toBe(false);
  });

  it("check an image's name and bytes", () => {
    for (const n of ["0123456789abcdef.png", "0123456789abcdef.jpg", "0123456789abcdef.webp", "0123456789abcdef.gif"]) {
      expect(ScratchImageNameSchema.safeParse(n).success, n).toBe(true);
    }
    expect(ScratchImageNameSchema.safeParse("0123456789ABCDEF.png").success).toBe(false);
    expect(ScratchImageNameSchema.safeParse("../secrets.png").success).toBe(false);
    expect(ScratchImageNameSchema.safeParse("0123456789abcdef.jpeg").success).toBe(false);
    const get = cmd("GET", "/api/scratch/images/0123456789abcdef.png");
    expect(get.response.safeParse(new Uint8Array([0x89, 0x50])).success).toBe(true);
    expect(get.response.safeParse({ name: "0123456789abcdef.png" }).success, "bytes, not JSON").toBe(false);
  });
});
