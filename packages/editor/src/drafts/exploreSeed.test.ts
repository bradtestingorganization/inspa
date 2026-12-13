import { describe, expect, it } from "vitest";
import { applySceneOp, emptyScene, type Layer } from "@inspa/protocol";
import { exploreDraftName, exploreSeedOps, tokenStrip } from "./exploreSeed.js";
import { explorePlace, withDefaultProps } from "./startExplore.js";

const components = ["Button", "Card", "StatusPill", "Field", "Table", "Tabs", "Avatar"].map((name) => ({ name, file: `src/components/${name}.tsx` }));
const tokens = [
  { name: "--color-accent", value: "#2b59ff" },
  { name: "--color-ink", value: "#0e0f12" },
  { name: "--color-accent", value: "#5b7cff" }, // the dark theme's override: not a second swatch
  { name: "--space-2", value: "8px" },
  { name: "--space-4", value: "1rem" },
  { name: "--font-sans", value: '"Geist", system-ui, sans-serif' },
  { name: "--font-size-sm", value: "13px" },
  { name: "--font-size-xl", value: "24px" },
  { name: "--font-weight-medium", value: "500" },
  { name: "--radius-md", value: "8px" },
];

const seed = (project = "Ledgerly") => {
  let n = 0;
  return exploreSeedOps({ project, components, tokens }, { x: 2000, y: 100 }, () => `l${n++}`);
};

describe("explore draft seed (#1794, PF-Explore P0-12)", () => {
  it("is one top-level frame named Explore · <project>, everything else inside it", () => {
    const { frame, ops } = seed();
    const layers = ops.map((o) => (o.op === "create" ? o.layer : null)).filter((l): l is Layer => !!l);
    expect(layers).toHaveLength(ops.length);
    expect(layers[0]).toMatchObject({ id: frame, kind: "frame", parent: null, name: "Explore · Ledgerly", box: { x: 2000, y: 100, w: 1280 } });
    expect(layers.slice(1).every((l) => l.parent === frame)).toBe(true);
    // Every op applies to an empty scene: the protocol's own checks agree.
    let scene = emptyScene();
    for (const o of ops) scene = applySceneOp(scene, o);
    expect(scene.children[""]).toEqual([frame]);
    // Every child sits inside the frame.
    const f = layers[0]!.box;
    for (const l of layers.slice(1)) {
      expect(l.box.x + l.box.w).toBeLessThanOrEqual(f.w);
      expect(l.box.y + l.box.h).toBeLessThanOrEqual(f.h);
    }
    expect(exploreDraftName("")).toBe("Explore");
  });

  it("puts each component in once, from its own file, at its own defaults, without overlapping", () => {
    const { ops } = seed();
    const comps = ops.flatMap((o) => (o.op === "create" && o.layer.kind === "component" ? [o.layer] : []));
    expect(comps.map((c) => c.component)).toEqual(components.map((c) => c.name));
    expect(comps.map((c) => (c.kind === "component" ? c.from : ""))).toEqual(components.map((c) => c.file));
    expect(comps.every((c) => c.kind === "component" && c.props === undefined)).toBe(true);
    for (const a of comps)
      for (const b of comps)
        if (a !== b)
          expect(a.box.x + a.box.w <= b.box.x || b.box.x + b.box.w <= a.box.x || a.box.y + a.box.h <= b.box.y || b.box.y + b.box.h <= a.box.y).toBe(true);
  });

  it("adds the token strip: colour swatches by token, type sizes and spacing steps", () => {
    const strip = tokenStrip(tokens);
    expect(strip.colours).toEqual(["--color-accent", "--color-ink"]);
    expect(strip.type.map((t) => t.name)).toEqual(["--font-size-sm", "--font-size-xl"]);
    expect(strip.spacing).toEqual([
      { name: "--space-2", px: 8 },
      { name: "--space-4", px: 16 },
    ]);
    expect(strip.family).toBe("--font-sans");
    const { ops } = seed();
    const layers = ops.flatMap((o) => (o.op === "create" ? [o.layer] : []));
    const swatches = layers.filter((l) => l.kind === "rect" && l.style?.fill && "token" in l.style.fill);
    expect(swatches.map((l) => l.style?.fill)).toEqual([{ token: "--color-accent" }, { token: "--color-ink" }]);
    const texts = layers.flatMap((l) => (l.kind === "text" ? [l.text] : []));
    expect(texts).toEqual(expect.arrayContaining(["Components", "Colour", "Type", "Spacing", "Aa --font-size-xl · 24px", "--space-4 · 16px"]));
    const xl = layers.find((l) => l.kind === "text" && l.text.startsWith("Aa --font-size-xl"));
    expect(xl?.kind === "text" && xl.typeStyle).toEqual({ value: "var(--font-size-xl) / 1.3 var(--font-sans, sans-serif)" });
  });

  it("says so when the project has no components, and still shows its tokens", () => {
    const { ops } = exploreSeedOps(
      { project: "Empty", components: [], tokens },
      { x: 0, y: 0 },
      (() => {
        let n = 0;
        return () => `e${n++}`;
      })(),
    );
    const texts = ops.flatMap((o) => (o.op === "create" && o.layer.kind === "text" ? [o.layer.text] : []));
    expect(texts[0]).toBe("Components: none found in this project yet");
    expect(texts).toContain("Colour");
  });

  it("lands right of every frame and drawing", () => {
    expect(explorePlace([], [])).toEqual({ x: 0, y: 0 });
    expect(explorePlace([{ x: 0, y: 40, w: 1280 }], [{ x: 1400, y: -20, w: 300 }])).toEqual({ x: 1860, y: -20 });
  });

  it("renders each component at its default variant: the Library's Default cell props, required props filled", () => {
    const library = [
      {
        name: "StatusPill",
        file: "src/components/StatusPill.tsx",
        props: [
          { name: "status", type: "string", optional: false, values: ["paid", "pending"] },
          { name: "size", type: "string", optional: true },
        ],
      },
      {
        name: "Button",
        file: "src/components/Button.tsx",
        props: [{ name: "variant", type: "string", optional: true, values: ["primary", "ghost"], default: "primary" }],
      },
    ];
    const out = withDefaultProps(components.slice(0, 3), library);
    expect(out[0]).toEqual(components[0]); // Button: nothing required, its own default variant
    expect(out[2]).toEqual({ ...components[2], props: { status: "paid" } });
    let n = 0;
    const { ops } = exploreSeedOps({ project: "Ledgerly", components: out, tokens: [] }, { x: 0, y: 0 }, () => `p${n++}`);
    const pill = ops.flatMap((o) => (o.op === "create" && o.layer.kind === "component" && o.layer.component === "StatusPill" ? [o.layer] : []))[0];
    expect(pill?.kind === "component" && pill.props).toEqual({ status: "paid" });
  });
});
