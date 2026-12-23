import { expect, it } from "vitest";
import type { ElementRef } from "../overlay/selection.js";
import { pictureTarget } from "./picture.js";

const frame = (id: string, x: number, over = {}) => ({
  id,
  name: `Page ${id}`,
  route: `/${id}`,
  x,
  y: 0,
  w: 100,
  h: 100,
  src: `http://localhost:1/${id}?state=empty`,
  ...over,
});
const frames = [frame("a", 0), frame("b", 1000), frame("c", 2000, { src: null })];
const at = { frames, selected: null, camera: { x: 0, y: 0, zoom: 1 }, size: { width: 2100, height: 100 } };

it("is of the selection, else the selected page, else the page in the middle of the window", () => {
  expect(pictureTarget(at)).toEqual({ of: "Page b", name: "Page-b", route: "/b?state=empty", width: 100, height: 100 });
  expect(pictureTarget({ ...at, selected: "a" })?.of).toBe("Page a");
  const element = { frameId: "a", src: "A.tsx:1:1", usage: "B.tsx:2:2", name: "Button" } as ElementRef;
  expect(pictureTarget({ ...at, element })).toMatchObject({
    of: "what you selected",
    name: "Page-a-Button",
    element: { src: "A.tsx:1:1", usage: "B.tsx:2:2" },
  });
});

it("is of nothing without a page to show", () => {
  expect(pictureTarget({ ...at, frames: [] })).toBeNull();
  expect(pictureTarget({ ...at, frames: [frames[2]!], selected: "c" })).toBeNull();
});
