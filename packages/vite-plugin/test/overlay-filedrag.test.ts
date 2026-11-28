// @vitest-environment happy-dom
// Asset drop (#314): a file drag that enters straight over the canvas only reaches the app's
// document, so the overlay tells the UI (drag started) and forwards a drop it lands.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import type { OverlayToUiMessage } from "../src/overlay/protocol.js";

function dragEvent(type: string, types: string[], files: File[] = []) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "dataTransfer", { value: { types, files, dropEffect: "none" } });
  return ev as DragEvent;
}

describe("file drags over the app (#314)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  const hello = () =>
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "inspa:hello", version: 1 }, source: window.parent, origin: "http://localhost:4400" }),
    );
  const fileMsgs = () => messages.filter((m) => m.msg.type === "inspa:file-drag" || m.msg.type === "inspa:file-drop");

  beforeEach(() => {
    document.body.innerHTML = `<div id="app"><p id="p">Hi</p><div id="own"></div></div>`;
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }) });
  });
  afterEach(() => overlay.destroy());

  it("says nothing before inspa:hello, and leaves the browser default alone", () => {
    const over = dragEvent("dragover", ["Files"]);
    document.getElementById("p")!.dispatchEvent(dragEvent("dragenter", ["Files"]));
    document.getElementById("p")!.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(false);
    expect(fileMsgs()).toEqual([]);
  });

  it("posts inspa:file-drag to the hello origin when a file drag enters, and ignores non-file drags", () => {
    hello();
    document.getElementById("p")!.dispatchEvent(dragEvent("dragenter", ["text/plain"]));
    expect(fileMsgs()).toEqual([]);
    document.getElementById("p")!.dispatchEvent(dragEvent("dragenter", ["Files"]));
    expect(fileMsgs()).toEqual([{ msg: { type: "inspa:file-drag", version: 1 }, origin: "http://localhost:4400" }]);
    const over = dragEvent("dragover", ["Files"]);
    document.getElementById("p")!.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true); // so a drop lands here, not in a new tab
  });

  it("forwards the first dropped file as inspa:file-drop and cancels the browser's default", () => {
    hello();
    const file = new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" });
    const drop = dragEvent("drop", ["Files"], [file]);
    document.getElementById("p")!.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    const sent = fileMsgs();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.msg).toMatchObject({ type: "inspa:file-drop", version: 1 });
    expect((sent[0]!.msg as { file: File }).file).toBe(file);
    expect(sent[0]!.origin).toBe("http://localhost:4400");
  });

  it("leaves drops the app handles itself to the app", () => {
    hello();
    const own = document.getElementById("own")!;
    const mine = (e: Event) => e.preventDefault();
    own.addEventListener("drop", mine);
    own.dispatchEvent(dragEvent("drop", ["Files"], [new File(["x"], "a.png", { type: "image/png" })]));
    own.removeEventListener("drop", mine);
    expect(fileMsgs()).toEqual([]);
  });
});
