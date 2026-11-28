import { describe, expect, it } from "vitest";
import { dataUrlBase64, imageFiles, imageProblem, MAX_IMAGES, parseImages, requestImages } from "./images.js";
import { parseThread, threadReducer, EMPTY_THREAD } from "./threadModel.js";

describe("reference images (#269)", () => {
  it("checks type, size and count with a clear message", () => {
    expect(imageProblem({ type: "image/png", size: 1000 }, 0)).toBeNull();
    expect(imageProblem({ type: "image/webp", size: 1000 }, 3)).toBeNull();
    expect(imageProblem({ type: "image/gif", size: 10, name: "a.gif" }, 0)).toBe("a.gif: only PNG, JPEG or WebP images can be attached.");
    expect(imageProblem({ type: "image/jpeg", size: 5 * 1024 * 1024 }, 0)).toMatch(/5\.0 MB; images can be at most 4 MB/);
    expect(imageProblem({ type: "image/png", size: 10 }, MAX_IMAGES)).toMatch(/up to 4 images/);
  });

  it("builds the request payload: bytes for new images, refs for earlier ones", () => {
    expect(
      requestImages([
        { mediaType: "image/png", src: "data:image/png;base64,AAAA", data: "AAAA", name: "m.png" },
        { mediaType: "image/jpeg", src: "/api/session/thread/image?entry=t1&i=0", ref: "t1/0" },
        { mediaType: "image/png", src: "" },
      ]),
    ).toEqual([{ mediaType: "image/png", data: "AAAA", name: "m.png" }, { ref: "t1/0" }]);
    expect(dataUrlBase64("data:image/png;base64,QUJD")).toBe("QUJD");
    expect(dataUrlBase64("blob:x")).toBeNull();
  });

  it("keeps only image files from a paste or drop", () => {
    const files = [new File(["x"], "a.png", { type: "image/png" }), new File(["x"], "a.txt", { type: "text/plain" })];
    expect(imageFiles(files).map((f) => f.name)).toEqual(["a.png"]);
    expect(imageFiles(null)).toEqual([]);
  });

  it("parses the server's thread images and keeps them through start / load", () => {
    expect(parseImages([{ mediaType: "image/png", ref: "t1/0", url: "/u" }, { mediaType: "text/html", ref: "x" }, null])).toEqual([
      { mediaType: "image/png", ref: "t1/0", src: "/u" },
    ]);
    expect(parseImages([])).toBeUndefined();
    const [e] = parseThread({
      entries: [{ id: "t1", prompt: "p", selection: { src: "a:1" }, status: "done", images: [{ mediaType: "image/webp", ref: "t1/0", name: "m.webp" }] }],
    });
    expect(e!.images).toEqual([{ mediaType: "image/webp", ref: "t1/0", src: "", name: "m.webp" }]);
    const img = { mediaType: "image/png" as const, src: "data:image/png;base64,AA==", data: "AA==" };
    const s = threadReducer(EMPTY_THREAD, { type: "start", id: "local-1", prompt: "p", selection: { src: "a:1" }, images: [img] });
    expect(s.entries[0]!.images).toEqual([img]);
  });
});
