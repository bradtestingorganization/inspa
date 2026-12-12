import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  editMotion,
  formatTransition,
  MotionError,
  parseMotionPatch,
  parseTransition,
  readCssMotion,
  readMotion,
  readTailwindMotion,
  springEasing,
  writeCssMotion,
  writeTailwindTransition,
} from "./motion.js";

describe("the transition shorthand", () => {
  it("parses and formats lists, times in s or ms, easing functions with commas", () => {
    expect(parseTransition("background-color 0.2s ease-out, transform 140ms cubic-bezier(.2, .8, .2, 1) 40ms")).toEqual([
      { property: "background-color", durationMs: 200, easing: "ease-out", delayMs: 0 },
      { property: "transform", durationMs: 140, easing: "cubic-bezier(.2, .8, .2, 1)", delayMs: 40 },
    ]);
    expect(parseTransition("none")).toEqual([]);
    expect(formatTransition([{ property: "opacity", durationMs: 200, easing: "ease-out", delayMs: 0 }])).toBe("opacity 200ms ease-out");
  });

  it("maps POL-Motion springs to a linear() that ends at 1", () => {
    const s = springEasing("spring.pick")!;
    expect(s.easing).toMatch(/^linear\(0, .*, 1\)$/);
    expect(s.durationMs).toBeGreaterThan(100);
    expect(s.durationMs).toBeLessThan(1000);
    expect(formatTransition([{ property: "transform", durationMs: 320, easing: "spring.pick", delayMs: 0 }])).toContain("linear(0,");
    expect(springEasing("bouncy")).toBeNull();
  });

  it("refuses values that could break out of a declaration", () => {
    expect(() => parseMotionPatch({ transition: [{ property: "color", durationMs: 100, easing: "ease; } body { color: red" }] })).toThrow(MotionError);
    expect(() => parseMotionPatch({ states: { hover: [{ prop: "color", value: "red; }" }] } })).toThrow(MotionError);
    expect(() => parseMotionPatch({ states: { pressed: [{ prop: "color", value: "red" }] } })).toThrow(/state/);
    expect(() => parseMotionPatch({})).toThrow(/Nothing to change/);
    // Nothing that could close the JSX string or the Tailwind class it is written into.
    expect(() => parseMotionPatch({ transition: [{ property: "color", durationMs: 1, easing: 'cubic-bezier(0,0,1,1)" + alert(1) + "' }] })).toThrow(
      MotionError,
    );
    expect(() => parseMotionPatch({ transition: [{ property: "color", durationMs: 1, easing: "linear(0, 1)] evil" }] })).toThrow(MotionError);
    expect(() => parseMotionPatch({ states: { hover: [{ prop: "color", value: "`${x}`" }] } })).toThrow(MotionError);
  });
});

const CSS = `.toggle {\n  display: flex;\n  background: transparent;\n}\n\n.toggle:hover {\n  color: var(--ink);\n}\n\n.other {\n  color: red;\n}\n`;

describe("plain CSS", () => {
  it("reads the rule's transition and its state rules", () => {
    const css = CSS.replace("display: flex;", "display: flex;\n  transition: color 120ms ease;");
    expect(readCssMotion(css, "toggle")).toMatchObject({
      transition: [{ property: "color", durationMs: 120, easing: "ease", delayMs: 0 }],
      states: { hover: [{ prop: "color", value: "var(--ink)" }] },
      line: 1,
    });
  });

  it("adds a transition and sets a state value in place; everything else stays byte for byte", () => {
    const out = writeCssMotion(CSS, "toggle", {
      transition: [{ property: "background-color", durationMs: 200, easing: "ease-out", delayMs: 0 }],
      states: { hover: [{ prop: "background", value: "var(--surface-muted)" }] },
    });
    expect(out).toBe(
      `.toggle {\n  display: flex;\n  background: transparent;\n  transition: background-color 200ms ease-out;\n}\n\n.toggle:hover {\n  color: var(--ink);\n  background: var(--surface-muted);\n}\n\n.other {\n  color: red;\n}\n`,
    );
  });

  it("adds a missing state rule right after the element's rule, and removes a declaration for an empty value", () => {
    const out = writeCssMotion(CSS, "toggle", {
      states: { focusVisible: [{ prop: "outline", value: "2px solid blue" }], hover: [{ prop: "color", value: "" }] },
    });
    expect(out).toContain(
      ".toggle {\n  display: flex;\n  background: transparent;\n}\n\n.toggle:focus-visible {\n  outline: 2px solid blue;\n}\n\n.toggle:hover {\n}",
    );
  });

  it("round trip: writing what it reads changes nothing, however it was spelled", () => {
    const css = CSS.replace("display: flex;", "display: flex;\n  transition: color .2s ease-out;");
    const read = readCssMotion(css, "toggle")!;
    expect(writeCssMotion(css, "toggle", { transition: read.transition, states: read.states })).toBe(css);
  });

  it("an empty list removes the transition line", () => {
    const css = CSS.replace("display: flex;", "display: flex;\n  transition: color 200ms;");
    expect(writeCssMotion(css, "toggle", { transition: [] })).toBe(CSS);
  });
});

describe("Tailwind", () => {
  it("reads transition utilities (defaults included) and state variants", () => {
    expect(readTailwindMotion("px-4 transition-colors duration-200 ease-out hover:bg-blue-600 focus-visible:ring-2 md:hover:bg-red-500")).toEqual({
      transition: [{ property: "colors", durationMs: 200, easing: "ease-out", delayMs: 0 }],
      states: { hover: [{ prop: "class", value: "bg-blue-600" }], focusVisible: [{ prop: "class", value: "ring-2" }] },
    });
    expect(readTailwindMotion("transition").transition).toEqual([{ property: "default", durationMs: 150, easing: "cubic-bezier(0.4, 0, 0.2, 1)", delayMs: 0 }]);
    expect(readTailwindMotion("p-4").transition).toEqual([]);
  });

  it("replaces the motion utilities where they were, and adds them at the end when there were none", () => {
    expect(writeTailwindTransition("px-4 transition duration-150 rounded", [{ property: "colors", durationMs: 200, easing: "ease-out", delayMs: 0 }])).toBe(
      "px-4 transition-colors duration-200 ease-out rounded",
    );
    expect(writeTailwindTransition("px-4", [{ property: "opacity", durationMs: 300, easing: "cubic-bezier(.2, .8, .2, 1)", delayMs: 50 }])).toBe(
      "px-4 transition-opacity duration-300 ease-[cubic-bezier(.2,.8,.2,1)] delay-50",
    );
    expect(writeTailwindTransition("px-4 transition duration-200", [])).toBe("px-4");
  });

  it("round trip: no churn", () => {
    const cls = "transition-colors duration-200 ease-out px-4";
    expect(writeTailwindTransition(cls, readTailwindMotion(cls).transition)).toBe(cls);
    const arb = "px-4 transition-all duration-[250ms] ease-[cubic-bezier(.2,.8,.2,1)]";
    expect(writeTailwindTransition(arb, readTailwindMotion(arb).transition)).toBe(arb);
  });

  it("refuses what Tailwind can't say with one utility set", () => {
    expect(() => writeTailwindTransition("p-4", [{ property: "width", durationMs: 1, easing: "ease", delayMs: 0 }])).toThrow(/no transition utility/);
  });
});

describe("readMotion / editMotion on a project", () => {
  let dir: string;
  const file = (rel: string) => readFile(path.join(dir, rel), "utf8");
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-motion-"));
    await mkdir(path.join(dir, "src"), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("CSS: writes the transition and the hover colour into the element's stylesheet", async () => {
    await writeFile(path.join(dir, "src/Nav.tsx"), `import "./Nav.css";\nexport const Nav = () => (\n  <button className="toggle">Help</button>\n);\n`);
    await writeFile(path.join(dir, "src/Nav.css"), CSS);
    const before = await readMotion(dir, "src/Nav.tsx:3:3");
    expect(before).toMatchObject({ system: "css", writable: true, source: "src/Nav.css:1", transition: [] });
    const r = await editMotion(dir, {
      src: "src/Nav.tsx:3:3",
      patch: {
        transition: [{ property: "background-color", durationMs: 200, easing: "ease-out", delayMs: 0 }],
        states: { hover: [{ prop: "background-color", value: "#eef" }] },
      },
    });
    expect(r.files).toEqual(["src/Nav.css"]);
    expect(r.after.transition).toEqual([{ property: "background-color", durationMs: 200, easing: "ease-out", delayMs: 0 }]);
    expect(await file("src/Nav.css")).toContain("transition: background-color 200ms ease-out;");
    expect(await file("src/Nav.css")).toContain(".toggle:hover {\n  color: var(--ink);\n  background-color: #eef;\n}");
    await expect(editMotion(dir, { src: "src/Nav.tsx:3:3", patch: { transition: r.after.transition } })).rejects.toMatchObject({ reason: "unchanged" });
  });

  it("CSS modules: `styles.button` writes the module's `.button` rule", async () => {
    await writeFile(path.join(dir, "src/B.tsx"), `import styles from "./B.module.css";\nexport const B = () => <a className={styles.button}>x</a>;\n`);
    await writeFile(path.join(dir, "src/B.module.css"), `.button {\n  color: red;\n}\n`);
    expect(await readMotion(dir, "src/B.tsx:2:24")).toMatchObject({ system: "css-module", source: "src/B.module.css:1" });
    await editMotion(dir, { src: "src/B.tsx:2:24", patch: { states: { active: [{ prop: "opacity", value: "0.8" }] } } });
    expect(await file("src/B.module.css")).toBe(`.button {\n  color: red;\n}\n\n.button:active {\n  opacity: 0.8;\n}\n`);
  });

  it("inline style: reads and writes the transition, refuses states with a plain why", async () => {
    const src = `export const C = () => <div style={{ color: "red" }}>x</div>;\n`;
    await writeFile(path.join(dir, "src/C.tsx"), src);
    expect(await readMotion(dir, "src/C.tsx:1:24")).toMatchObject({ system: "inline", writable: true, transition: [] });
    await editMotion(dir, { src: "src/C.tsx:1:24", patch: { transition: [{ property: "opacity", durationMs: 200, easing: "ease-out", delayMs: 0 }] } });
    expect(await file("src/C.tsx")).toBe(`export const C = () => <div style={{ color: "red", transition: "opacity 200ms ease-out" }}>x</div>;\n`);
    await editMotion(dir, { src: "src/C.tsx:1:24", patch: { transition: [{ property: "opacity", durationMs: 300, easing: "ease-out", delayMs: 0 }] } });
    expect(await file("src/C.tsx")).toContain(`transition: "opacity 300ms ease-out"`);
    const kept = await file("src/C.tsx");
    await expect(
      editMotion(dir, {
        src: "src/C.tsx:1:24",
        patch: { transition: [{ property: "opacity", durationMs: 1, easing: 'linear(0,1)" + alert(1) + "', delayMs: 0 }] },
      }),
    ).rejects.toMatchObject({ reason: "invalid" });
    expect(await file("src/C.tsx")).toBe(kept);
    await expect(editMotion(dir, { src: "src/C.tsx:1:24", patch: { states: { hover: [{ prop: "color", value: "blue" }] } } })).rejects.toMatchObject({
      reason: "unsupported",
    });
  });

  it("Framer Motion: read, shown, never written", async () => {
    const src = `import { motion } from "framer-motion";\nexport const D = () => <motion.div animate={{ x: 1 }} transition={{ duration: 0.2, ease: "easeOut" }}>x</motion.div>;\n`;
    await writeFile(path.join(dir, "src/D.tsx"), src);
    const read = await readMotion(dir, "src/D.tsx:2:24");
    expect(read).toMatchObject({ system: "library", writable: false, transition: [{ durationMs: 200, easing: "ease-out" }] });
    expect(read.why).toMatch(/Framer Motion/);
    await expect(editMotion(dir, { src: "src/D.tsx:2:24", patch: { transition: [] } })).rejects.toMatchObject({ reason: "library" });
    expect(await file("src/D.tsx")).toBe(src);
  });

  it("GSAP in the file: read-only with why", async () => {
    await writeFile(path.join(dir, "src/G.tsx"), `import gsap from "gsap";\nexport const G = () => <div className="g">x</div>;\n`);
    expect(await readMotion(dir, "src/G.tsx:2:24")).toMatchObject({ system: "library", writable: false, why: expect.stringMatching(/GSAP/) });
  });

  it("Tailwind: writes utilities into the className literal", async () => {
    await writeFile(path.join(dir, "src/app.css"), `@import "tailwindcss";\n`);
    await writeFile(path.join(dir, "src/T.tsx"), `export const T = () => <button className="px-4 rounded">x</button>;\n`);
    expect(await readMotion(dir, "src/T.tsx:1:24")).toMatchObject({ system: "tailwind", writable: true, transition: [] });
    await editMotion(dir, { src: "src/T.tsx:1:24", patch: { transition: [{ property: "colors", durationMs: 200, easing: "ease-out", delayMs: 0 }] } });
    expect(await file("src/T.tsx")).toBe(`export const T = () => <button className="px-4 rounded transition-colors duration-200 ease-out">x</button>;\n`);
  });
});
