/** Sheet focus helpers (E12 SF-1): what gets focus back, and which elements are Tab stops. */
import { afterEach, describe, expect, it } from "vitest";
import { dialogOpener, focusables } from "./useDialogFocus.js";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("dialogOpener", () => {
  it("is the menu's trigger when the sheet was picked from a menu (the item goes away with the menu)", () => {
    document.body.innerHTML = `<span class="ip-menu"><button class="ip-menu-trigger" id="more">⋯</button><div class="ip-menu-pop"><button id="item">Crit deck</button></div></span>`;
    expect(dialogOpener(document.getElementById("item"))?.id).toBe("more");
  });

  it("is the open menu's trigger when focus is elsewhere (a pointer click on the item left it on the canvas)", () => {
    document.body.innerHTML = `<div id="canvas" tabindex="0"></div><span class="ip-menu"><button class="ip-menu-trigger" id="shut">⋯</button></span><span class="ip-menu" data-open><button class="ip-menu-trigger" id="more">⋯</button><div class="ip-menu-pop"><button>Crit deck</button></div></span>`;
    expect(dialogOpener(document.getElementById("canvas"))?.id).toBe("more");
    expect(dialogOpener(document.body)?.id).toBe("more");
  });

  it("is the focused element otherwise, and nothing when focus is on the page", () => {
    document.body.innerHTML = `<button id="b">Open</button>`;
    expect(dialogOpener(document.getElementById("b"))?.id).toBe("b");
    expect(dialogOpener(document.body)).toBeNull();
    expect(dialogOpener(null)).toBeNull();
  });
});

describe("focusables", () => {
  it("lists enabled Tab stops in order, leaving out disabled, tabindex -1 and hidden ones", () => {
    document.body.innerHTML = `<section tabindex="-1" id="root">
      <button id="a">A</button><button id="off" disabled>Off</button><input id="i" /><input type="hidden" />
      <div tabindex="-1" id="skip"></div><div hidden><button id="h">Hidden</button></div><textarea id="t"></textarea>
    </section>`;
    expect(focusables(document.getElementById("root")!).map((e) => e.id)).toEqual(["a", "i", "t"]);
  });
});
