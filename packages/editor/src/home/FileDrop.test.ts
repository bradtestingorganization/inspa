import { describe, expect, it } from "vitest";
import { MAX_FILE_MB, sizeLabel } from "./FileDrop.js";

describe("Upload a file (Home)", () => {
  it("reads sizes as people do", () => {
    expect(sizeLabel(340 * 1024)).toBe("340 KB");
    expect(sizeLabel(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(sizeLabel(10)).toBe("1 KB");
  });
  it("holds a file to the server's 10 MB", () => {
    expect(MAX_FILE_MB).toBe(10);
  });
});
