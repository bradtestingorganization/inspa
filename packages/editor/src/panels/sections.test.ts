import { afterEach, describe, expect, it, vi } from "vitest";
import type { Frame, SharedSection } from "../doc.js";
import { linkOverlay } from "../layers/overlayLink.js";
import { createOverlayStore, type ElementRef } from "../overlay/selection.js";
import { createViewStore } from "../view.js";
import { pageRoute, sectionRows, selectSectionOn } from "./sections.js";

const frame = (id: string, route: string, extra: Partial<Frame> = {}): Frame => ({ id, name: id, route, x: 0, y: 0, w: 10, h: 10, src: null, ...extra });
const section = (name: string, pages: string[], label = `${pages.length} pages`): SharedSection => ({ name, file: `components/${name}.html`, pages, label });

describe("shared sections in Screens (#1413, C07)", () => {
  it("maps a page file to the route the static server gives it", () => {
    expect(pageRoute("index.html")).toBe("/");
    expect(pageRoute("pricing.html")).toBe("/pricing.html");
    expect(pageRoute("pages/about.html")).toBe("/pages/about.html");
  });

  it("gives each section the first frame, in Screens order, whose page includes it", () => {
    const frames = [frame("home", "/"), frame("price", "/pricing.html")];
    const rows = sectionRows([section("site-header", ["index.html", "pricing.html"]), section("price-table", ["pricing.html"], "1 page")], frames);
    expect(rows.map((r) => [r.section.name, r.frame?.id])).toEqual([
      ["site-header", "home"],
      ["price-table", "price"],
    ]);
  });

  it("skips states and drafts, and leaves a section with no frame on the canvas without one", () => {
    const frames = [frame("home-empty", "/", { stateOf: "home" }), frame("d", "", { draft: true }), frame("home", "/index.html")];
    expect(sectionRows([section("site-header", ["index.html"])], frames)[0]!.frame?.id).toBe("home");
    expect(sectionRows([section("lonely", ["about.html"])], frames)[0]!.frame).toBeNull();
  });

  it("has no rows for a project without sections (a React app)", () => {
    expect(sectionRows(undefined, [frame("home", "/")])).toEqual([]);
    expect(sectionRows([], [frame("home", "/")])).toEqual([]);
  });

  describe("a row's click selects the section on its page", () => {
    afterEach(() => vi.useRealTimers());
    const header = section("site-header", ["index.html", "pricing.html"]);
    const ref = (frameId: string): ElementRef => ({
      frameId,
      src: "components/site-header.html:1:1",
      nth: 0,
      box: { x: 0, y: 0, width: 100, height: 20 },
      name: "header",
      isComponent: false,
      section: "site-header",
    });
    function setup(drawnAfter: number) {
      const view = createViewStore();
      const store = createOverlayStore(view);
      let asked = 0;
      linkOverlay(view, { store, resolve: () => null, sectionRef: (frameId, s) => (s === header && ++asked > drawnAfter ? ref(frameId) : null) });
      return { view, store, asked: () => asked };
    }

    it("selects it at once when the page has drawn it", () => {
      const { view, store } = setup(0);
      view.getState().select("home");
      selectSectionOn(view, "home", header);
      expect(store.getState().selection.map((e) => e.section)).toEqual(["site-header"]);
      expect(view.getState().selected).toBe("home");
    });

    it("waits for a page that is still coming live, and gives up once another frame is selected", () => {
      vi.useFakeTimers();
      const { view, store, asked } = setup(2);
      view.getState().select("home");
      selectSectionOn(view, "home", header, 100, 10);
      expect(store.getState().selection).toEqual([]);
      vi.advanceTimersByTime(200);
      expect(store.getState().selection[0]?.frameId).toBe("home");

      const late = setup(5);
      late.view.getState().select("home");
      selectSectionOn(late.view, "home", header, 100, 10);
      late.view.getState().select("pricing");
      vi.advanceTimersByTime(2000);
      expect(late.store.getState().selection).toEqual([]);
      expect(late.asked()).toBe(1);
      expect(asked()).toBe(3);
    });

    it("stops when cancelled, and after its tries", () => {
      vi.useFakeTimers();
      const { view, store, asked } = setup(100);
      view.getState().select("home");
      const cancel = selectSectionOn(view, "home", header, 100, 5);
      vi.advanceTimersByTime(1000);
      expect(asked()).toBe(5);
      expect(store.getState().selection).toEqual([]);
      const again = setup(1);
      again.view.getState().select("home");
      selectSectionOn(again.view, "home", header, 100, 5)();
      vi.advanceTimersByTime(1000);
      expect(again.asked()).toBe(1);
      cancel();
    });
  });
});
