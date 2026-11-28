import { describe, expect, it } from "vitest";
import { cellMode, cellShotQuery, harnessRoute, RenderedCache } from "./renderOnce.js";

describe("render once", () => {
  it("asks the shot service for the harness page at the cell's size, versioned by the app's reloads", () => {
    const url = "http://localhost:5173/__inspa/harness?name=Button&file=src%2FButton.tsx&single=1";
    expect(harnessRoute(url)).toBe("/__inspa/harness?name=Button&file=src%2FButton.tsx&single=1");
    expect(harnessRoute(null)).toBeNull();
    expect(harnessRoute("not a url")).toBeNull();
    expect(cellShotQuery(url, 240, 120, "sys-3")).toEqual({ route: "/__inspa/harness?name=Button&file=src%2FButton.tsx&single=1", w: 240, h: 120, v: "sys-3" });
    // The shot service takes at least 100px a side.
    expect(cellShotQuery(url, 60, 40, "v")).toMatchObject({ w: 100, h: 100 });
  });

  it("shows a picture, goes live only for the selected sheet or a picture that failed", () => {
    const cache = new RenderedCache();
    expect(cellMode({ selected: false, shotSrc: "/a.png", cache })).toBe("image");
    expect(cellMode({ selected: true, shotSrc: "/a.png", cache })).toBe("live");
    expect(cellMode({ selected: false, shotSrc: null, cache })).toBe("live");
    cache.set("/a.png", "failed");
    expect(cellMode({ selected: false, shotSrc: "/a.png", cache })).toBe("live");
  });

  it("remembers what loaded (a remount shows it at once), and forgets the oldest past its size", () => {
    const cache = new RenderedCache(2);
    cache.set("/a", "loaded");
    cache.set("/b", "loaded");
    cache.set("/a", "loaded");
    cache.set("/c", "loaded");
    expect(cache.get("/b")).toBeUndefined();
    expect(cache.get("/a")).toBe("loaded");
    expect(cache.size).toBe(2);
  });
});
