import { describe, expect, it, vi } from "vitest";
import type { ScratchItem } from "./scratchModel.js";
import { paintSketch, renderSketchImage, type SketchCtx, sketchBlockList, sketchReferences, sketchScene, SKETCH_IMAGE_MAX } from "./sketchImage.js";
import { sketchPrompt } from "./sketchCanvasModel.js";

/** A sketch with two labelled boxes (header on top, table below), an arrow between them, a note and a scribble. */
const sketch: ScratchItem = {
  id: "k1",
  kind: "sketch",
  x: 1000,
  y: 500,
  w: 1200,
  h: 760,
  name: "Invoices",
  marks: [
    { kind: "box", x: 400, y: 300, w: 600, h: 300 },
    { kind: "box", x: 40, y: 40, w: 1100, h: 100 },
    { kind: "note", at: { x: 60, y: 60 }, text: "header" },
    { kind: "note", at: { x: 420, y: 320 }, text: "table of invoices" },
    { kind: "arrow", from: { x: 500, y: 140 }, to: { x: 500, y: 300 } },
    { kind: "note", at: { x: 60, y: 700 }, text: "sticky footer?" },
    { kind: "pen", points: [{ x: 100, y: 650 }, { x: 200, y: 660 }] },
  ],
};
const photo: ScratchItem = { id: "i1", kind: "image", x: 1100, y: 1100, w: 320, h: 200, image: "0123456789abcdef.png" };
const farAway: ScratchItem = { id: "i2", kind: "image", x: 5000, y: 5000, w: 320, h: 200, image: "fedcba9876543210.png" };

describe("sketchScene", () => {
  it("draws the paper, the reference images on the sketch, every mark, then the block numbers (snapshot)", () => {
    const scene = sketchScene(sketch, [sketch, photo, farAway]);
    expect(scene).toMatchInlineSnapshot(`
      {
        "height": 760,
        "ops": [
          {
            "h": 760,
            "op": "paper",
            "w": 1200,
          },
          {
            "h": 200,
            "name": "0123456789abcdef.png",
            "op": "image",
            "w": 320,
            "x": 100,
            "y": 600,
          },
          {
            "h": 300,
            "op": "rect",
            "w": 600,
            "x": 400,
            "y": 300,
          },
          {
            "h": 100,
            "op": "rect",
            "w": 1100,
            "x": 40,
            "y": 40,
          },
          {
            "op": "note",
            "text": "header",
            "x": 60,
            "y": 60,
          },
          {
            "op": "note",
            "text": "table of invoices",
            "x": 420,
            "y": 320,
          },
          {
            "op": "line",
            "points": [
              {
                "x": 500,
                "y": 140,
              },
              {
                "x": 500,
                "y": 300,
              },
            ],
          },
          {
            "op": "line",
            "points": [
              {
                "x": 506.94213982588093,
                "y": 285.58449811356127,
              },
              {
                "x": 500,
                "y": 300,
              },
              {
                "x": 493.05786017411907,
                "y": 285.58449811356127,
              },
            ],
          },
          {
            "op": "note",
            "text": "sticky footer?",
            "x": 60,
            "y": 700,
          },
          {
            "op": "line",
            "points": [
              {
                "x": 100,
                "y": 650,
              },
              {
                "x": 200,
                "y": 660,
              },
            ],
          },
          {
            "n": 1,
            "op": "badge",
            "x": 40,
            "y": 40,
          },
          {
            "n": 2,
            "op": "badge",
            "x": 400,
            "y": 300,
          },
        ],
        "scale": 1,
        "width": 1200,
      }
    `);
  });

  it("scales a big sketch down to SKETCH_IMAGE_MAX on its longest side, never up", () => {
    const big = sketchScene({ ...sketch, w: 3200, h: 1000 });
    expect(big.width).toBe(SKETCH_IMAGE_MAX);
    expect(big.height).toBe(500);
    expect(big.scale).toBe(0.5);
    expect(sketchScene({ ...sketch, w: 400, h: 300 }).scale).toBe(1);
  });

  it("takes only the reference images that overlap the sketch, in its coordinates", () => {
    expect(sketchReferences([photo, farAway, sketch], sketch)).toEqual([{ name: photo.image, x: 100, y: 600, w: 320, h: 200 }]);
  });
});

describe("sketchBlockList", () => {
  it("numbers the closed shapes top to bottom, as the image's badges and the prompt's blocks, with their labels and places", () => {
    expect(sketchBlockList(sketch)).toEqual([
      { n: 1, label: "header", x: 3, y: 5, w: 92, h: 13 },
      { n: 2, label: "table of invoices", x: 33, y: 39, w: 50, h: 39 },
    ]);
    // The same numbering the prompt uses.
    expect(sketchPrompt(sketch)).toMatch(/block 1 at 3% from the left and 5% from the top.*\(“header”\); block 2 at 33%/);
  });
});

/** A 2D context that records what is drawn. */
function recorder() {
  const calls: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(t, k: string) {
      if (k in t) return t[k];
      return (...a: unknown[]) => calls.push(`${k}(${a.map((x) => (typeof x === "number" ? Math.round(x * 10) / 10 : typeof x === "string" ? x : "img")).join(",")})`);
    },
    set(t, k: string, v) {
      t[k] = v;
      return true;
    },
  });
  return { ctx: ctx as unknown as SketchCtx, calls };
}

describe("paintSketch", () => {
  it("scales, fills the paper, draws the loaded images, strokes the boxes and lines, writes the notes and numbers", () => {
    const { ctx, calls } = recorder();
    const img = {} as CanvasImageSource;
    paintSketch(ctx, sketchScene(sketch, [photo, farAway]), new Map([[photo.image!, img]]));
    expect(calls[0]).toBe("save()");
    expect(calls[1]).toBe("scale(1,1)");
    expect(calls[2]).toBe("fillRect(0,0,1200,760)");
    expect(calls).toContain("drawImage(img,100,600,320,200)");
    expect(calls).toContain("strokeRect(400,300,600,300)");
    expect(calls).toContain("strokeRect(40,40,1100,100)");
    expect(calls).toContain("fillText(header,60,60)");
    expect(calls).toContain("fillText(sticky footer?,60,700)");
    expect(calls).toContain("moveTo(100,650)");
    expect(calls).toContain("lineTo(200,660)");
    expect(calls).toContain("fillText(1,40,40)");
    expect(calls).toContain("fillText(2,400,300)");
    expect(calls[calls.length - 1]).toBe("restore()");
  });

  it("leaves out a reference image that didn't load", () => {
    const { ctx, calls } = recorder();
    paintSketch(ctx, sketchScene(sketch, [photo]));
    expect(calls.some((c) => c.startsWith("drawImage"))).toBe(false);
  });
});

describe("renderSketchImage", () => {
  it("paints on a canvas of the scene's size and returns a PNG PromptImage with the blocks", async () => {
    const { ctx, calls } = recorder();
    const canvas = { width: 0, height: 0, getContext: () => ctx, toDataURL: vi.fn(() => "data:image/png;base64,iVBORw0KGgo=") };
    const loadImage = vi.fn(async () => ({}) as CanvasImageSource);
    const out = await renderSketchImage(sketch, { items: [photo], loadImage, createCanvas: () => canvas as unknown as HTMLCanvasElement });
    expect([canvas.width, canvas.height]).toEqual([1200, 760]);
    expect(loadImage).toHaveBeenCalledWith(photo.image);
    expect(calls).toContain("drawImage(img,100,600,320,200)");
    expect(out.image).toEqual({ mediaType: "image/png", src: "data:image/png;base64,iVBORw0KGgo=", data: "iVBORw0KGgo=", name: "invoices.png" });
    expect(out.blocks.map((b) => b.label)).toEqual(["header", "table of invoices"]);
  });

  it("still renders when a reference image fails to load, and throws where there is no 2D canvas", async () => {
    const { ctx } = recorder();
    const canvas = { width: 0, height: 0, getContext: () => ctx, toDataURL: () => "data:image/png;base64,AAAA" };
    await expect(renderSketchImage(sketch, { items: [photo], loadImage: () => Promise.reject(new Error("404")), createCanvas: () => canvas as unknown as HTMLCanvasElement })).resolves.toMatchObject({ image: { data: "AAAA" } });
    const none = { getContext: () => null };
    await expect(renderSketchImage(sketch, { createCanvas: () => none as unknown as HTMLCanvasElement })).rejects.toThrow(/can't draw/);
  });
});
