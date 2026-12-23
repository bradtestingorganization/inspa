import { expect, test } from "vitest";
import { linkRoute } from "./linkRoute.js";

const page = (x: number, y: number) => ({ x, y, w: 100, h: 100 });

test("a link runs straight to the screen beside or under it, with its pill between them", () => {
  const el = { x: 40, y: 40, w: 20, h: 10 };
  expect(linkRoute(page(0, 0), page(140, 0), el)).toEqual({ d: "M60 45 H132", x: 120, y: 45 });
  expect(linkRoute(page(140, 0), page(0, 0), { ...el, x: 180 })).toEqual({ d: "M180 45 H108", x: 120, y: 45 });
  expect(linkRoute(page(0, 0), page(0, 140), el)).toEqual({ d: "M50 50 V132", x: 50, y: 120 });
});

test("a screen out of line is reached with a bend", () => {
  expect(linkRoute(page(0, 0), page(140, 300), null).d).toBe("M100 50 H120 V350 H132");
});
