import { expect, it } from "vitest";
import { FRAMES_EMPTY, type FrameFacts } from "../frames/facts.js";
import { firstPicked, imageFrames, imageOf } from "./images.js";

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
const frames = [frame("a", 0), frame("b", 1000), frame("c", 2000, { src: null }), frame("d", 3000, { name: "Dialog", stateOf: "a", recipe: { steps: [] } })];
const at = { frames, selection: [], camera: { x: 0, y: 0, zoom: 1 }, size: { width: 2100, height: 100 } };

it("starts with the selected pages, else the page in the middle of the window", () => {
  expect(firstPicked(at)).toEqual(["b"]);
  expect(firstPicked({ ...at, selection: ["c", "d", "a"] })).toEqual(["a", "d"]);
  expect(firstPicked({ ...at, frames: [] })).toEqual([]);
  expect(imageFrames(frames).map((f) => f.id)).toEqual(["a", "b", "d"]);
});

it("is of the page as the canvas shows it: its size, state and theme, or one element of it", () => {
  const facts = { ...FRAMES_EMPTY, frames: { a: { theme: "dark" } as FrameFacts, b: { theme: "system" } as FrameFacts } };
  expect(imageOf(frames, frames[1]!, facts)).toEqual({ name: "Page b", route: "/b?state=empty", width: 100, height: 100 });
  expect(imageOf(frames, frames[1]!, { ...facts, appTheme: "dark" })).toMatchObject({ theme: "dark" });
  expect(imageOf(frames, frames[3]!, facts)).toMatchObject({ name: "Page a · Dialog", recipe: { steps: [] } });
  expect(imageOf(frames, frames[0]!, facts, { src: "A.tsx:1:1", usage: "B.tsx:2:2", name: "Button" })).toMatchObject({
    name: "Page a Button",
    theme: "dark",
    src: "A.tsx:1:1",
    usage: "B.tsx:2:2",
  });
});
