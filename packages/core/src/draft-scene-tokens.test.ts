/** DX-10 (#1538): the draft scene model offers tokens first, marks raw values, and snaps them on Make it real. */
import { sceneFromJson, type SceneJson } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { sceneOffTokens, snapSceneToTokens, tokenChoices, type SceneToken } from "./draft-scene-tokens.js";

const TOKENS: SceneToken[] = [
  { name: "--brand-500", value: "#4f46e5" },
  { name: "--paper", value: "#ffffff" },
  { name: "--space-2", value: "8px" },
  { name: "--space-4", value: "16px" },
  { name: "--radius-md", value: "8px" },
  { name: "--font-size-md", value: "16px" },
  { name: "--font-size-lg", value: "20px" },
  { name: "--shadow-sm", value: "0 1px 2px rgba(0, 0, 0, 0.08)" },
];

const box = { x: 0, y: 0, w: 100, h: 100 };
const scene = (): SceneJson => ({
  version: 1,
  layers: [
    {
      id: "f",
      kind: "frame",
      parent: null,
      box,
      layout: { mode: "stack", direction: "column", gap: { value: "15px" }, padding: { value: "11px" } },
      style: { fill: { token: "--paper" } },
    },
    { id: "r", kind: "rect", parent: "f", box, style: { fill: { value: "#5047e6" }, stroke: { value: "#ff3366" }, radius: { value: "7" } } },
    { id: "t", kind: "text", parent: "f", box, text: "Pay", color: { value: "#4f46e5" }, typeStyle: { value: "19px" } },
    { id: "n", kind: "note", parent: null, box, text: "check copy", color: "yellow" },
  ] as SceneJson["layers"],
});

describe("tokenChoices", () => {
  it("offers the project's tokens of the slot's kind first, then an off-token current value", () => {
    const c = tokenChoices(TOKENS, "color", { value: "#123456" });
    expect(c.map((x) => x.label)).toEqual(["brand-500", "paper", "#123456"]);
    expect(c[0]!.ref).toEqual({ token: "--brand-500" });
    expect(c.at(-1)).toMatchObject({ offToken: true });
    expect(tokenChoices(TOKENS, "spacing").map((x) => x.label)).toEqual(["space-2", "space-4"]);
    expect(tokenChoices(TOKENS, "font-size").map((x) => x.label)).toEqual(["font-size-md", "font-size-lg"]);
  });

  it("does not repeat a current value equal to a token", () => {
    expect(tokenChoices(TOKENS, "spacing", { value: "16px" }).map((x) => x.label)).toEqual(["space-2", "space-4"]);
  });
});

describe("sceneOffTokens", () => {
  it("marks each raw value with the nearest token and a Snap to label, skipping notes and token refs", () => {
    const offs = sceneOffTokens(scene(), TOKENS);
    expect(offs.map((o) => `${o.layer}.${o.field}=${o.value}`)).toEqual([
      "f.layout.gap=15px",
      "f.layout.padding=11px",
      "r.style.fill=#5047e6",
      "r.style.stroke=#ff3366",
      "r.style.radius=7",
      "t.color=#4f46e5",
      "t.typeStyle=19px",
    ]);
    expect(offs.find((o) => o.field === "style.fill")).toMatchObject({ nearest: { token: "--brand-500" }, snapLabel: "Snap to brand-500" });
  });
});

describe("snapSceneToTokens", () => {
  it("snaps values within ΔE 2 / 2 px onto their token and lists the rest", () => {
    const before = scene();
    const r = snapSceneToTokens(before, TOKENS);
    const layer = (id: string) => r.scene.layers.find((l) => l.id === id) as Record<string, unknown>;
    expect(layer("f").layout).toMatchObject({ gap: { token: "--space-4" }, padding: { value: "11px" } });
    expect(layer("r").style).toEqual({ fill: { token: "--brand-500" }, stroke: { value: "#ff3366" }, radius: { token: "--radius-md" } });
    expect(layer("t")).toMatchObject({ color: { token: "--brand-500" }, typeStyle: { token: "--font-size-lg" } });
    expect(r.left.map((o) => `${o.layer}.${o.field}`)).toEqual(["f.layout.padding", "r.style.stroke"]);
    expect(r.snapped).toHaveLength(5);
    // The input is untouched and the result is still a valid scene.
    expect(before.layers[1]).toMatchObject({ style: { fill: { value: "#5047e6" } } });
    expect(() => sceneFromJson(r.scene)).not.toThrow();
  });

  it("a drawn screen with only near-token values has 0 off-token values once made real", () => {
    const s: SceneJson = {
      version: 1,
      layers: [
        { id: "f", kind: "frame", parent: null, box, style: { fill: { value: "#fefefe" }, radius: { value: "9px" } } },
        { id: "t", kind: "text", parent: "f", box, text: "Hi", color: { value: "#4f47e5" } },
      ] as SceneJson["layers"],
    };
    const r = snapSceneToTokens(s, TOKENS);
    expect(r.left).toEqual([]);
    expect(sceneOffTokens(r.scene, TOKENS)).toEqual([]);
  });
});
