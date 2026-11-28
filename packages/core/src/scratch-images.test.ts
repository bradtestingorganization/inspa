/** Ink v8 §12.11: reference images on Scratch are stored once by hash, in .inspa/, and only real images. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readScratchImage, saveScratchImage, SCRATCH_IMAGE_NAME, sniffScratchImage } from "./scratch-images.js";
import { parseWorkspace } from "./workspace.js";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-scratch-img-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("scratch images", () => {
  it("stores a PNG under .inspa once, by hash, and reads it back with its type", async () => {
    const name = await saveScratchImage(root, PNG);
    expect(name).toMatch(SCRATCH_IMAGE_NAME);
    expect(await saveScratchImage(root, PNG)).toBe(name);
    expect(await readScratchImage(root, name)).toEqual({ bytes: Buffer.from(PNG), type: "image/png" });
    expect(await readScratchImage(root, "../workspace.json")).toBeNull();
  });

  it("refuses anything that isn't an image", async () => {
    expect(sniffScratchImage(new TextEncoder().encode("<svg/>"))).toBeNull();
    await expect(saveScratchImage(root, new TextEncoder().encode("hello"))).rejects.toThrow(/Only PNG/);
  });

  it("an image item survives the workspace parser only with a stored name", () => {
    const ws = parseWorkspace({
      schemaVersion: 2,
      screens: [],
      scratch: [
        { id: "i1", kind: "image", image: "0123456789abcdef.png", text: "Moodboard", x: 0, y: 0, w: 400, h: 300 },
        { id: "i2", kind: "image", image: "../../etc/passwd", x: 0, y: 0, w: 400, h: 300 },
      ],
    });
    expect(ws.scratch).toEqual([{ id: "i1", kind: "image", image: "0123456789abcdef.png", text: "Moodboard", x: 0, y: 0, w: 400, h: 300 }]);
  });
});
