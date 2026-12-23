/** Drawings in a message: what goes in, how it is said, and what sending leaves behind. */
import { beforeEach, describe, expect, it } from "vitest";
import { saidText } from "../runs/chats.js";
import { canvasScene } from "./canvasScene.js";
import { createFor } from "./draw.js";
import { attach, attachedIn, drawings, drawingName, drawingsSent, drawnContext, drawnIn } from "./message.js";
import { applyOp, readScene } from "./yscene.js";

const { doc } = canvasScene();
const at = { x: 0, y: 0 };

describe("drawings in the message", () => {
  beforeEach(() => {
    drawings.setState({ attached: [] });
    for (const id of Object.keys(readScene(doc).layers)) if (readScene(doc).layers[id]) applyOp(doc, { op: "delete", id }, "test");
    applyOp(doc, createFor("frame", at, { x: 300, y: 200 }, null, at, "screen"), "test");
    applyOp(doc, createFor("text", { x: 20, y: 20 }, { x: 90, y: 40 }, "screen", at, "words"), "test");
    applyOp(doc, { op: "update", id: "words", patch: { text: "Remind Stark" } }, "test");
    applyOp(doc, createFor("ellipse", { x: 400, y: 0 }, { x: 440, y: 20 }, null, at, "ring"), "test");
  });

  it("a shape inside a drawn screen puts the screen in, once", () => {
    attach(readScene(doc), ["words"]);
    attach(readScene(doc), ["screen", "ring"]);
    expect(attachedIn(readScene(doc), drawings.getState().attached)).toEqual(["screen", "ring"]);
  });

  it("says what is drawn, a screen's insides under it; the chat counts the drawings and hides the words", () => {
    const said = `Like this${drawnContext(readScene(doc), ["screen", "ring"])}`;
    expect(drawingName(readScene(doc), readScene(doc).layers.screen!)).toBe("Remind Stark");
    expect(said).toContain("\n  - ");
    expect(said).toContain(': "Remind Stark"');
    expect(drawnIn(said)).toBe(2);
    expect(drawnIn("Like this")).toBe(0);
    expect(saidText({ prompt: said, kind: "app" })).toBe("Like this");
  });

  it("sending empties the message and marks a drawn screen as used", () => {
    attach(readScene(doc), ["screen", "ring"]);
    drawingsSent(["screen", "ring"]);
    expect(drawings.getState().attached).toEqual([]);
    expect(readScene(doc).layers.screen!.used).toBe(true);
    expect(readScene(doc).layers.ring!.used).toBeUndefined();
  });
});
