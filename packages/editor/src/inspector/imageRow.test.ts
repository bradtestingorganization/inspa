import { describe, expect, it } from "vitest";
import type { ElementRef } from "../overlay/selection.js";
import { assetOf, movedWith, pictureAt } from "./ImageRow.js";

const img: ElementRef = { frameId: "f", src: "src/App.tsx:14:7", nth: 0, box: { x: 0, y: 0, width: 1, height: 1 }, name: "img", isComponent: false };
const asset = (path: string) => ({ path, name: path.split("/").pop()!, bytes: 1, url: `/${path}` });

describe("what is a picture", () => {
  it("is an img where it is written, and a component's where it is used", () => {
    expect(pictureAt(img)).toEqual(["src/App.tsx:14:7"]);
    expect(pictureAt({ ...img, name: "p" })).toEqual([]);
    expect(pictureAt({ ...img, name: "Image", isComponent: true, usage: "app/page.tsx:8:7" })).toEqual(["app/page.tsx:8:7", "src/App.tsx:14:7"]);
    // A package's picture has no name of its own to go by: it is called an image by what it draws.
    expect(pictureAt({ ...img, name: "Component", isComponent: true, label: "Image" })).toEqual(["src/App.tsx:14:7"]);
    expect(pictureAt({ ...img, name: "Card", isComponent: true })).toEqual([]);
  });
});

describe("the file a picture shows", () => {
  const assets = [asset("public/hero.svg"), asset("src/assets/logo.svg")];
  it("finds a public path, an import, and nothing for a picture on the web", () => {
    expect(assetOf({ kind: "literal", value: "/hero.svg" } as never, assets)?.path).toBe("public/hero.svg");
    expect(assetOf({ kind: "import", value: "./assets/logo.svg" } as never, assets)?.path).toBe("src/assets/logo.svg");
    expect(assetOf({ kind: "literal", value: "https://example.com/hero.svg" } as never, assets)).toBeUndefined();
  });
});

describe("the picture after a swap", () => {
  it("follows the lines an added import pushed it down", () => {
    expect(movedWith(img, "src/App.tsx:14:7#0011223344556677.8899aabbccddeeff", "src/App.tsx:15:7").src).toBe("src/App.tsx:15:7");
    expect(movedWith(img, "src/App.tsx:14:7", "src/App.tsx:14:7")).toBe(img);
  });
  it("moves where a component is used, not the file it comes from", () => {
    const used = { ...img, src: "src/Photo.tsx:3:5", usage: "src/App.tsx:14:7" };
    expect(movedWith(used, "src/App.tsx:14:7", "src/App.tsx:15:7")).toMatchObject({ src: "src/Photo.tsx:3:5", usage: "src/App.tsx:15:7" });
  });
});
