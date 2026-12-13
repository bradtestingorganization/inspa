import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  editMotion,
  formatTransition,
  MOTION_PRESETS,
  motionEditSummary,
  MotionError,
  parseMotionPatch,
  parseTransition,
  presetOf,
  readCssMotion,
  readMotion,
  readTailwindMotion,
  springEasing,
  writeCssMotion,
  writeTailwindTransition,
} from "./motion.js";

describe("the transition shorthand", () => {
  it("parses and formats lists, times in s or ms, easing functions with commas", () => {
    expect(
      parseTransition(
        "background-color 0.2s ease-out, transform 140ms cubic-bezier(.2, .8, .2, 1) 40ms",
      ),
    ).toEqual([
      {
        property: "background-color",
        durationMs: 200,
        easing: "ease-out",
        delayMs: 0,
      },
      {
        property: "transform",
        durationMs: 140,
        easing: "cubic-bezier(.2, .8, .2, 1)",
        delayMs: 40,
      },
    ]);
    expect(parseTransition("none")).toEqual([]);
    expect(
      formatTransition([
        {
          property: "opacity",
          durationMs: 200,
          easing: "ease-out",
          delayMs: 0,
        },
      ]),
    ).toBe("opacity 200ms ease-out");
  });

  it("maps POL-Motion springs to a linear() that ends at 1", () => {
    const s = springEasing("spring.pick")!;
    expect(s.easing).toMatch(/^linear\(0, .*, 1\)$/);
    expect(s.durationMs).toBeGreaterThan(100);
    expect(s.durationMs).toBeLessThan(1000);
    expect(
      formatTransition([
        {
          property: "transform",
          durationMs: 320,
          easing: "spring.pick",
          delayMs: 0,
        },
      ]),
    ).toContain("linear(0,");
    expect(springEasing("bouncy")).toBeNull();
  });

  it("refuses values that could break out of a declaration", () => {
    expect(() =>
      parseMotionPatch({
        transition: [
          {
            property: "color",
            durationMs: 100,
            easing: "ease; } body { color: red",
          },
        ],
      }),
    ).toThrow(MotionError);
    expect(() =>
      parseMotionPatch({
        states: { hover: [{ prop: "color", value: "red; }" }] },
      }),
    ).toThrow(MotionError);
    expect(() =>
      parseMotionPatch({
        states: { pressed: [{ prop: "color", value: "red" }] },
      }),
    ).toThrow(/state/);
    expect(() => parseMotionPatch({})).toThrow(/Nothing to change/);
    // Nothing that could close the JSX string or the Tailwind class it is written into.
    expect(() =>
      parseMotionPatch({
        transition: [
          {
            property: "color",
            durationMs: 1,
            easing: 'cubic-bezier(0,0,1,1)" + alert(1) + "',
          },
        ],
      }),
    ).toThrow(MotionError);
    expect(() =>
      parseMotionPatch({
        transition: [
          { property: "color", durationMs: 1, easing: "linear(0, 1)] evil" },
        ],
      }),
    ).toThrow(MotionError);
    expect(() =>
      parseMotionPatch({
        states: { hover: [{ prop: "color", value: "`${x}`" }] },
      }),
    ).toThrow(MotionError);
  });
});

const CSS = `.toggle {\n  display: flex;\n  background: transparent;\n}\n\n.toggle:hover {\n  color: var(--ink);\n}\n\n.other {\n  color: red;\n}\n`;

describe("plain CSS", () => {
  it("reads the rule's transition and its state rules", () => {
    const css = CSS.replace(
      "display: flex;",
      "display: flex;\n  transition: color 120ms ease;",
    );
    expect(readCssMotion(css, "toggle")).toMatchObject({
      transition: [
        { property: "color", durationMs: 120, easing: "ease", delayMs: 0 },
      ],
      states: { hover: [{ prop: "color", value: "var(--ink)" }] },
      line: 1,
    });
  });

  it("adds a transition and sets a state value in place; everything else stays byte for byte", () => {
    const out = writeCssMotion(CSS, "toggle", {
      transition: [
        {
          property: "background-color",
          durationMs: 200,
          easing: "ease-out",
          delayMs: 0,
        },
      ],
      states: {
        hover: [{ prop: "background", value: "var(--surface-muted)" }],
      },
    });
    expect(out).toBe(
      `.toggle {\n  display: flex;\n  background: transparent;\n  transition: background-color 200ms ease-out;\n}\n\n.toggle:hover {\n  color: var(--ink);\n  background: var(--surface-muted);\n}\n\n.other {\n  color: red;\n}\n`,
    );
  });

  it("adds a missing state rule right after the element's rule, and removes a declaration for an empty value", () => {
    const out = writeCssMotion(CSS, "toggle", {
      states: {
        focusVisible: [{ prop: "outline", value: "2px solid blue" }],
        hover: [{ prop: "color", value: "" }],
      },
    });
    expect(out).toContain(
      ".toggle {\n  display: flex;\n  background: transparent;\n}\n\n.toggle:focus-visible {\n  outline: 2px solid blue;\n}\n\n.toggle:hover {\n}",
    );
  });

  it("round trip: writing what it reads changes nothing, however it was spelled", () => {
    const css = CSS.replace(
      "display: flex;",
      "display: flex;\n  transition: color .2s ease-out;",
    );
    const read = readCssMotion(css, "toggle")!;
    expect(
      writeCssMotion(css, "toggle", {
        transition: read.transition,
        states: read.states,
      }),
    ).toBe(css);
  });

  it("an empty list removes the transition line", () => {
    const css = CSS.replace(
      "display: flex;",
      "display: flex;\n  transition: color 200ms;",
    );
    expect(writeCssMotion(css, "toggle", { transition: [] })).toBe(CSS);
  });
});

describe("Tailwind", () => {
  it("reads transition utilities (defaults included) and state variants", () => {
    expect(
      readTailwindMotion(
        "px-4 transition-colors duration-200 ease-out hover:bg-blue-600 focus-visible:ring-2 md:hover:bg-red-500",
      ),
    ).toEqual({
      transition: [
        { property: "colors", durationMs: 200, easing: "ease-out", delayMs: 0 },
      ],
      states: {
        hover: [{ prop: "class", value: "bg-blue-600" }],
        focusVisible: [{ prop: "class", value: "ring-2" }],
      },
    });
    expect(readTailwindMotion("transition").transition).toEqual([
      {
        property: "default",
        durationMs: 150,
        easing: "cubic-bezier(0.4, 0, 0.2, 1)",
        delayMs: 0,
      },
    ]);
    expect(readTailwindMotion("p-4").transition).toEqual([]);
  });

  it("replaces the motion utilities where they were, and adds them at the end when there were none", () => {
    expect(
      writeTailwindTransition("px-4 transition duration-150 rounded", [
        { property: "colors", durationMs: 200, easing: "ease-out", delayMs: 0 },
      ]),
    ).toBe("px-4 transition-colors duration-200 ease-out rounded");
    expect(
      writeTailwindTransition("px-4", [
        {
          property: "opacity",
          durationMs: 300,
          easing: "cubic-bezier(.2, .8, .2, 1)",
          delayMs: 50,
        },
      ]),
    ).toBe(
      "px-4 transition-opacity duration-300 ease-[cubic-bezier(.2,.8,.2,1)] delay-50",
    );
    expect(writeTailwindTransition("px-4 transition duration-200", [])).toBe(
      "px-4",
    );
  });

  it("round trip: no churn", () => {
    const cls = "transition-colors duration-200 ease-out px-4";
    expect(
      writeTailwindTransition(cls, readTailwindMotion(cls).transition),
    ).toBe(cls);
    const arb =
      "px-4 transition-all duration-[250ms] ease-[cubic-bezier(.2,.8,.2,1)]";
    expect(
      writeTailwindTransition(arb, readTailwindMotion(arb).transition),
    ).toBe(arb);
  });

  it("refuses what Tailwind can't say with one utility set", () => {
    expect(() =>
      writeTailwindTransition("p-4", [
        { property: "width", durationMs: 1, easing: "ease", delayMs: 0 },
      ]),
    ).toThrow(/no transition utility/);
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
    await writeFile(
      path.join(dir, "src/Nav.tsx"),
      `import "./Nav.css";\nexport const Nav = () => (\n  <button className="toggle">Help</button>\n);\n`,
    );
    await writeFile(path.join(dir, "src/Nav.css"), CSS);
    const before = await readMotion(dir, "src/Nav.tsx:3:3");
    expect(before).toMatchObject({
      system: "css",
      writable: true,
      source: "src/Nav.css:1",
      transition: [],
    });
    const r = await editMotion(dir, {
      src: "src/Nav.tsx:3:3",
      patch: {
        transition: [
          {
            property: "background-color",
            durationMs: 200,
            easing: "ease-out",
            delayMs: 0,
          },
        ],
        states: { hover: [{ prop: "background-color", value: "#eef" }] },
      },
    });
    expect(r.files).toEqual(["src/Nav.css"]);
    expect(r.after.transition).toEqual([
      {
        property: "background-color",
        durationMs: 200,
        easing: "ease-out",
        delayMs: 0,
      },
    ]);
    expect(await file("src/Nav.css")).toContain(
      "transition: background-color 200ms ease-out;",
    );
    expect(await file("src/Nav.css")).toContain(
      ".toggle:hover {\n  color: var(--ink);\n  background-color: #eef;\n}",
    );
    await expect(
      editMotion(dir, {
        src: "src/Nav.tsx:3:3",
        patch: { transition: r.after.transition },
      }),
    ).rejects.toMatchObject({ reason: "unchanged" });
  });

  it("CSS modules: `styles.button` writes the module's `.button` rule", async () => {
    await writeFile(
      path.join(dir, "src/B.tsx"),
      `import styles from "./B.module.css";\nexport const B = () => <a className={styles.button}>x</a>;\n`,
    );
    await writeFile(
      path.join(dir, "src/B.module.css"),
      `.button {\n  color: red;\n}\n`,
    );
    expect(await readMotion(dir, "src/B.tsx:2:24")).toMatchObject({
      system: "css-module",
      source: "src/B.module.css:1",
    });
    await editMotion(dir, {
      src: "src/B.tsx:2:24",
      patch: { states: { active: [{ prop: "opacity", value: "0.8" }] } },
    });
    expect(await file("src/B.module.css")).toBe(
      `.button {\n  color: red;\n}\n\n.button:active {\n  opacity: 0.8;\n}\n`,
    );
  });

  it("inline style: reads and writes the transition, refuses states with a plain why", async () => {
    const src = `export const C = () => <div style={{ color: "red" }}>x</div>;\n`;
    await writeFile(path.join(dir, "src/C.tsx"), src);
    expect(await readMotion(dir, "src/C.tsx:1:24")).toMatchObject({
      system: "inline",
      writable: true,
      transition: [],
    });
    await editMotion(dir, {
      src: "src/C.tsx:1:24",
      patch: {
        transition: [
          {
            property: "opacity",
            durationMs: 200,
            easing: "ease-out",
            delayMs: 0,
          },
        ],
      },
    });
    expect(await file("src/C.tsx")).toBe(
      `export const C = () => <div style={{ color: "red", transition: "opacity 200ms ease-out" }}>x</div>;\n`,
    );
    await editMotion(dir, {
      src: "src/C.tsx:1:24",
      patch: {
        transition: [
          {
            property: "opacity",
            durationMs: 300,
            easing: "ease-out",
            delayMs: 0,
          },
        ],
      },
    });
    expect(await file("src/C.tsx")).toContain(
      `transition: "opacity 300ms ease-out"`,
    );
    const kept = await file("src/C.tsx");
    await expect(
      editMotion(dir, {
        src: "src/C.tsx:1:24",
        patch: {
          transition: [
            {
              property: "opacity",
              durationMs: 1,
              easing: 'linear(0,1)" + alert(1) + "',
              delayMs: 0,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ reason: "invalid" });
    expect(await file("src/C.tsx")).toBe(kept);
    await expect(
      editMotion(dir, {
        src: "src/C.tsx:1:24",
        patch: { states: { hover: [{ prop: "color", value: "blue" }] } },
      }),
    ).rejects.toMatchObject({
      reason: "unsupported",
    });
  });

  it("Framer Motion: read, shown, never written", async () => {
    const src = `import { motion } from "framer-motion";\nexport const D = () => <motion.div animate={{ x: 1 }} transition={{ duration: 0.2, ease: "easeOut" }}>x</motion.div>;\n`;
    await writeFile(path.join(dir, "src/D.tsx"), src);
    const read = await readMotion(dir, "src/D.tsx:2:24");
    expect(read).toMatchObject({
      system: "library",
      writable: false,
      transition: [{ durationMs: 200, easing: "ease-out" }],
    });
    expect(read.why).toMatch(/Framer Motion/);
    await expect(
      editMotion(dir, { src: "src/D.tsx:2:24", patch: { transition: [] } }),
    ).rejects.toMatchObject({ reason: "library" });
    expect(await file("src/D.tsx")).toBe(src);
  });

  it("GSAP in the file: read-only with why", async () => {
    await writeFile(
      path.join(dir, "src/G.tsx"),
      `import gsap from "gsap";\nexport const G = () => <div className="g">x</div>;\n`,
    );
    expect(await readMotion(dir, "src/G.tsx:2:24")).toMatchObject({
      system: "library",
      writable: false,
      why: expect.stringMatching(/GSAP/),
    });
  });

  it("Tailwind: writes utilities into the className literal", async () => {
    await writeFile(path.join(dir, "src/app.css"), `@import "tailwindcss";\n`);
    await writeFile(
      path.join(dir, "src/T.tsx"),
      `export const T = () => <button className="px-4 rounded">x</button>;\n`,
    );
    expect(await readMotion(dir, "src/T.tsx:1:24")).toMatchObject({
      system: "tailwind",
      writable: true,
      transition: [],
    });
    await editMotion(dir, {
      src: "src/T.tsx:1:24",
      patch: {
        transition: [
          {
            property: "colors",
            durationMs: 200,
            easing: "ease-out",
            delayMs: 0,
          },
        ],
      },
    });
    expect(await file("src/T.tsx")).toBe(
      `export const T = () => <button className="px-4 rounded transition-colors duration-200 ease-out">x</button>;\n`,
    );
  });
});

describe("enter and exit (MO-3)", () => {
  let dir: string;
  const file = (rel: string) => readFile(path.join(dir, rel), "utf8");
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-motion-anim-"));
    await mkdir(path.join(dir, "src"), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const DIALOG_TSX = `import "./InvoiceDialog.css";\nexport const InvoiceDialog = () => (\n  <dialog className="invoice-dialog">Invoice</dialog>\n);\n`;
  const DIALOG_CSS = `.invoice-dialog {\n  padding: 24px;\n  transition: background-color 120ms ease;\n}\n\n.other {\n  color: red;\n}\n`;

  it("allow-discrete round-trips through the transition shorthand", () => {
    const v =
      "opacity 220ms ease-out, display 220ms ease-out allow-discrete, overlay 220ms ease-out allow-discrete";
    const list = parseTransition(v);
    expect(list[1]).toEqual({
      property: "display",
      durationMs: 220,
      easing: "ease-out",
      delayMs: 0,
      behavior: "allow-discrete",
    });
    expect(formatTransition(list)).toBe(v);
  });

  it("presets map to values, and values back to presets", () => {
    expect(MOTION_PRESETS.rise).toEqual({
      opacity: 0,
      transform: "translateY(8px)",
    });
    expect(presetOf({ opacity: 0, transform: "translateY( 8px )" })).toBe(
      "rise",
    );
    expect(presetOf({ opacity: 0, transform: "scale(0.97)" })).toBe("scale");
    expect(presetOf({ opacity: 0 })).toBe("fade");
    expect(presetOf({ opacity: 0.5 })).toBe("custom");
  });

  it("refuses enter values that could break out of a declaration", () => {
    expect(() =>
      parseMotionPatch({
        enter: {
          from: { transform: "scale(1)} body{color:red" },
          duration: 1,
          easing: "ease",
        },
      }),
    ).toThrow(MotionError);
    expect(() =>
      parseMotionPatch({
        enter: { preset: "bounce", duration: 1, easing: "ease" },
      }),
    ).toThrow(/preset/);
    expect(() =>
      parseMotionPatch({ enter: { duration: 1, easing: "ease" } }),
    ).toThrow(/preset or/);
    expect(
      parseMotionPatch({
        enter: { preset: "rise", duration: 220, easing: "ease-out" },
      }).enter,
    ).toMatchObject({ preset: "rise", duration: 220 });
  });

  it("CSS dialog: Enter = rise, 220ms, ease-out writes @starting-style next to the rule; a repeat is byte-identical", async () => {
    await writeFile(path.join(dir, "src/InvoiceDialog.tsx"), DIALOG_TSX);
    await writeFile(path.join(dir, "src/InvoiceDialog.css"), DIALOG_CSS);
    const sel = "src/InvoiceDialog.tsx:3:3";
    const before = await readMotion(dir, sel);
    expect(before.enter).toMatchObject({ preset: "none", writable: true });
    expect(before.exit).toMatchObject({
      preset: "none",
      supported: true,
      writable: true,
    });

    const r = await editMotion(dir, {
      src: sel,
      patch: { enter: { preset: "rise", duration: 220, easing: "ease-out" } },
    });
    expect(r.files).toEqual(["src/InvoiceDialog.css"]);
    expect(await file("src/InvoiceDialog.css")).toBe(
      `.invoice-dialog {\n  padding: 24px;\n  transition: background-color 120ms ease, opacity 220ms ease-out, transform 220ms ease-out;\n}\n\n` +
        `@starting-style {\n  .invoice-dialog {\n    opacity: 0;\n    transform: translateY(8px);\n  }\n}\n\n.other {\n  color: red;\n}\n`,
    );
    expect(r.after.enter).toEqual({
      preset: "rise",
      from: { opacity: 0, transform: "translateY(8px)" },
      duration: 220,
      easing: "ease-out",
      delay: 0,
      writable: true,
    });
    expect(
      motionEditSummary(r, {
        enter: { preset: "rise", duration: 220, easing: "ease-out" },
      }),
    ).toBe("Changed enter animation on <dialog>");
    // The rule stays un-nested, so MO-2's writer still finds it.
    expect(
      readCssMotion(await file("src/InvoiceDialog.css"), "invoice-dialog")
        ?.transition,
    ).toHaveLength(3);

    const written = await file("src/InvoiceDialog.css");
    await expect(
      editMotion(dir, {
        src: sel,
        patch: { enter: { preset: "rise", duration: 220, easing: "ease-out" } },
      }),
    ).rejects.toMatchObject({
      reason: "unchanged",
    });
    expect(await file("src/InvoiceDialog.css")).toBe(written);

    // Changing the preset updates the block in place.
    await editMotion(dir, {
      src: sel,
      patch: { enter: { preset: "scale", duration: 220, easing: "ease-out" } },
    });
    expect(await file("src/InvoiceDialog.css")).toContain(
      `@starting-style {\n  .invoice-dialog {\n    opacity: 0;\n    transform: scale(.97);\n  }\n}`,
    );
    expect((await readMotion(dir, sel)).enter.preset).toBe("scale");
  });

  it("CSS dialog: exit writes allow-discrete for display and overlay and the closed state's values", async () => {
    await writeFile(path.join(dir, "src/InvoiceDialog.tsx"), DIALOG_TSX);
    await writeFile(path.join(dir, "src/InvoiceDialog.css"), DIALOG_CSS);
    const sel = "src/InvoiceDialog.tsx:3:3";
    const r = await editMotion(dir, {
      src: sel,
      patch: { exit: { preset: "fade", duration: 160, easing: "ease-in" } },
    });
    const css = await file("src/InvoiceDialog.css");
    // The closing transition is the hidden state's own (it keeps the cascade's background-color); the base rule is untouched.
    expect(css).toContain(
      ".invoice-dialog {\n  padding: 24px;\n  transition: background-color 120ms ease;\n}",
    );
    expect(css).toContain(
      `}\n\n.invoice-dialog:not([open]) {\n  opacity: 0;\n  transition: background-color 120ms ease, opacity 160ms ease-in, display 160ms ease-in allow-discrete, overlay 160ms ease-in allow-discrete;\n}\n\n.other`,
    );
    expect(r.after.exit).toMatchObject({
      preset: "fade",
      supported: true,
      duration: 160,
      easing: "ease-in",
    });
    expect(
      motionEditSummary(r, {
        exit: { preset: "fade", duration: 160, easing: "ease-in" },
      }),
    ).toBe("Changed exit animation on <dialog>");
    await expect(
      editMotion(dir, {
        src: sel,
        patch: { exit: { preset: "fade", duration: 160, easing: "ease-in" } },
      }),
    ).rejects.toMatchObject({
      reason: "unchanged",
    });
    expect(await file("src/InvoiceDialog.css")).toBe(css);
  });

  it("toast hidden by a display:none rule: exit writes into that rule; [hidden] and popover pick their own state", async () => {
    await writeFile(
      path.join(dir, "src/Toast.css"),
      `.toast {\n  position: fixed;\n}\n\n.toast.toast--hidden {\n  display: none;\n}\n\n.tip {\n  color: red;\n}\n\n.pop {\n  color: blue;\n}\n`,
    );
    // The app adds `toast--hidden` to hide the toast; the exit is written on that rule.
    await writeFile(
      path.join(dir, "src/Toast.tsx"),
      `import "./Toast.css";\nexport const Toast = () => (\n  <div className="toast">Saved</div>\n);\nexport const Tip = () => <div className="tip" hidden>Tip</div>;\nexport const Pop = () => <div className="pop" popover="auto">Pop</div>;\n`,
    );
    await editMotion(dir, {
      src: "src/Toast.tsx:3:3",
      patch: {
        exit: { preset: "rise", duration: 200, easing: "ease-out" },
        enter: { preset: "rise", duration: 200, easing: "ease-out" },
      },
    });
    const css = await file("src/Toast.css");
    expect(css).toContain(
      ".toast.toast--hidden {\n  display: none;\n  opacity: 0;\n  transform: translateY(8px);\n  transition: opacity 200ms ease-out, transform 200ms ease-out, display 200ms ease-out allow-discrete;\n}",
    );
    expect(css).toContain("display 200ms ease-out allow-discrete");
    expect(css).not.toContain("overlay 200ms");
    expect(css).toContain("@starting-style {\n  .toast {");
    const read = await readMotion(dir, "src/Toast.tsx:3:3");
    expect(read.enter.preset).toBe("rise");
    expect(read.exit).toMatchObject({ preset: "rise", supported: true });

    await editMotion(dir, {
      src: "src/Toast.tsx:5:26",
      patch: { exit: { preset: "fade", duration: 150, easing: "ease" } },
    });
    expect(await file("src/Toast.css")).toContain(
      ".tip[hidden] {\n  opacity: 0;\n  transition: opacity 150ms ease, display 150ms ease allow-discrete;\n}",
    );
    await editMotion(dir, {
      src: "src/Toast.tsx:6:26",
      patch: { exit: { preset: "fade", duration: 150, easing: "ease" } },
    });
    expect(await file("src/Toast.css")).toContain(
      ".pop:not(:popover-open) {\n  opacity: 0;\n  transition: opacity 150ms ease, display 150ms ease allow-discrete, overlay 150ms ease allow-discrete;\n}",
    );
    expect(await file("src/Toast.css")).toContain(
      "overlay 150ms ease allow-discrete",
    );
  });

  it("enter and exit keep their own timing on one dialog (CSS): enter 220 ms ease-out, exit 140 ms ease-in", async () => {
    await writeFile(path.join(dir, "src/InvoiceDialog.tsx"), DIALOG_TSX);
    await writeFile(path.join(dir, "src/InvoiceDialog.css"), DIALOG_CSS);
    const sel = "src/InvoiceDialog.tsx:3:3";
    await editMotion(dir, {
      src: sel,
      patch: { enter: { preset: "rise", duration: 220, easing: "ease-out" } },
    });
    await editMotion(dir, {
      src: sel,
      patch: { exit: { preset: "fade", duration: 140, easing: "ease-in" } },
    });
    let read = await readMotion(dir, sel);
    expect(read.enter).toMatchObject({
      preset: "rise",
      duration: 220,
      easing: "ease-out",
    });
    expect(read.exit).toMatchObject({
      preset: "fade",
      duration: 140,
      easing: "ease-in",
      supported: true,
    });
    const css = await file("src/InvoiceDialog.css");
    expect(css).toContain(
      ".invoice-dialog {\n  padding: 24px;\n  transition: background-color 120ms ease, opacity 220ms ease-out, transform 220ms ease-out;\n}",
    );
    expect(css).toContain(
      ".invoice-dialog:not([open]) {\n  opacity: 0;\n  transition: background-color 120ms ease, opacity 140ms ease-in, transform 220ms ease-out, display 140ms ease-in allow-discrete, overlay 140ms ease-in allow-discrete;\n}",
    );
    // A later enter change leaves the exit's timing alone, and the other way round.
    await editMotion(dir, {
      src: sel,
      patch: { enter: { preset: "rise", duration: 300, easing: "ease-out" } },
    });
    await editMotion(dir, {
      src: sel,
      patch: { exit: { preset: "fade", duration: 120, easing: "ease-in" } },
    });
    read = await readMotion(dir, sel);
    expect(read.enter).toMatchObject({ duration: 300, easing: "ease-out" });
    expect(read.exit).toMatchObject({ duration: 120, easing: "ease-in" });
    // Both in one patch, and a repeat of it is unchanged and byte-identical.
    const both = {
      enter: { preset: "rise" as const, duration: 220, easing: "ease-out" },
      exit: { preset: "fade" as const, duration: 140, easing: "ease-in" },
    };
    await editMotion(dir, { src: sel, patch: both });
    const after = await file("src/InvoiceDialog.css");
    await expect(
      editMotion(dir, { src: sel, patch: both }),
    ).rejects.toMatchObject({ reason: "unchanged" });
    expect(await file("src/InvoiceDialog.css")).toBe(after);
  });

  it("enter and exit keep their own timing on one dialog (Tailwind)", async () => {
    await writeFile(path.join(dir, "src/app.css"), `@import "tailwindcss";\n`);
    await writeFile(
      path.join(dir, "src/Dialog.tsx"),
      `export const Dialog = () => <dialog className="rounded-lg p-6">x</dialog>;\n`,
    );
    const sel = "src/Dialog.tsx:1:29";
    await editMotion(dir, {
      src: sel,
      patch: { exit: { preset: "fade", duration: 140, easing: "ease-in" } },
    });
    await editMotion(dir, {
      src: sel,
      patch: { enter: { preset: "rise", duration: 220, easing: "ease-out" } },
    });
    const read = await readMotion(dir, sel);
    expect(read.enter).toMatchObject({
      preset: "rise",
      duration: 220,
      easing: "ease-out",
    });
    expect(read.exit).toMatchObject({
      preset: "fade",
      duration: 140,
      easing: "ease-in",
    });
    const src = await file("src/Dialog.tsx");
    expect(src).toContain(
      "not-open:duration-140 not-open:ease-in not-open:opacity-0",
    );
    expect(src).toContain("duration-220 ease-out");
    await expect(
      editMotion(dir, {
        src: sel,
        patch: { exit: { preset: "fade", duration: 140, easing: "ease-in" } },
      }),
    ).rejects.toMatchObject({
      reason: "unchanged",
    });
    expect(await file("src/Dialog.tsx")).toBe(src);
  });

  it("an element React unmounts reports exit supported:false with why, and the write is refused untouched", async () => {
    await writeFile(
      path.join(dir, "src/Toast.tsx"),
      `import "./Toast.css";\nexport const Toast = ({ open }: { open: boolean }) => (\n  <>{open && <div className="toast">Saved</div>}</>\n);\n`,
    );
    await writeFile(
      path.join(dir, "src/Toast.css"),
      `.toast {\n  position: fixed;\n}\n`,
    );
    const read = await readMotion(dir, "src/Toast.tsx:3:14");
    expect(read.exit).toMatchObject({
      supported: false,
      reason: expect.stringMatching(/removed by React/),
    });
    expect(read.enter.writable).toBe(true);
    await expect(
      editMotion(dir, {
        src: "src/Toast.tsx:3:14",
        patch: { exit: { preset: "fade", duration: 1, easing: "ease" } },
      }),
    ).rejects.toMatchObject({
      reason: "unsupported",
    });
    expect(await file("src/Toast.css")).toBe(
      `.toast {\n  position: fixed;\n}\n`,
    );
    // Nothing hides a plain element either.
    await writeFile(
      path.join(dir, "src/Card.tsx"),
      `import "./Toast.css";\nexport const Card = () => <div className="toast">x</div>;\n`,
    );
    expect((await readMotion(dir, "src/Card.tsx:2:27")).exit).toMatchObject({
      supported: false,
      reason: expect.stringMatching(/Nothing in CSS hides/),
    });
  });

  it("Tailwind: Enter = rise writes starting: utilities and a transition that covers them; a repeat is unchanged", async () => {
    await writeFile(path.join(dir, "src/app.css"), `@import "tailwindcss";\n`);
    const src = `export const Dialog = () => <dialog className="rounded-lg p-6 transition-colors duration-150">x</dialog>;\n`;
    await writeFile(path.join(dir, "src/Dialog.tsx"), src);
    const sel = "src/Dialog.tsx:1:29";
    expect((await readMotion(dir, sel)).enter).toMatchObject({
      preset: "none",
      writable: true,
    });
    const r = await editMotion(dir, {
      src: sel,
      patch: { enter: { preset: "rise", duration: 220, easing: "ease-out" } },
    });
    expect(await file("src/Dialog.tsx")).toBe(
      `export const Dialog = () => <dialog className="rounded-lg p-6 transition duration-220 ease-out starting:opacity-0 starting:translate-y-2">x</dialog>;\n`,
    );
    expect(r.after.enter).toEqual({
      preset: "rise",
      from: { opacity: 0, transform: "translateY(8px)" },
      duration: 220,
      easing: "ease-out",
      delay: 0,
      writable: true,
    });
    await expect(
      editMotion(dir, {
        src: sel,
        patch: { enter: { preset: "rise", duration: 220, easing: "ease-out" } },
      }),
    ).rejects.toMatchObject({
      reason: "unchanged",
    });
    await editMotion(dir, {
      src: sel,
      patch: { enter: { preset: "scale", duration: 220, easing: "ease-out" } },
    });
    expect(await file("src/Dialog.tsx")).toContain(
      `transition duration-220 ease-out starting:opacity-0 starting:scale-97"`,
    );
  });

  it("Tailwind: exit on a dialog writes not-open: utilities and transition-discrete; a repeat is unchanged; one undo-able literal", async () => {
    await writeFile(path.join(dir, "src/app.css"), `@import "tailwindcss";\n`);
    const src = `export const Dialog = () => <dialog className="rounded-lg p-6 transition duration-220 ease-out starting:opacity-0 starting:translate-y-2">x</dialog>;\n`;
    await writeFile(path.join(dir, "src/Dialog.tsx"), src);
    const sel = "src/Dialog.tsx:1:29";
    expect((await readMotion(dir, sel)).exit).toMatchObject({
      preset: "none",
      supported: true,
      writable: true,
    });
    const r = await editMotion(dir, {
      src: sel,
      patch: { exit: { preset: "fade", duration: 140, easing: "ease-out" } },
    });
    expect(await file("src/Dialog.tsx")).toBe(
      // The exit's timing sits under not-open:, so the enter keeps its 220 ms.
      `export const Dialog = () => <dialog className="rounded-lg p-6 transition duration-220 ease-out starting:opacity-0 starting:translate-y-2 transition-discrete not-open:duration-140 not-open:opacity-0">x</dialog>;\n`,
    );
    expect(r.after.exit).toEqual({
      preset: "fade",
      from: { opacity: 0 },
      duration: 140,
      easing: "ease-out",
      delay: 0,
      writable: true,
      supported: true,
    });
    // The enter is still read from its starting: utilities.
    expect(r.after.enter).toMatchObject({
      preset: "rise",
      duration: 220,
      easing: "ease-out",
    });
    await expect(
      editMotion(dir, {
        src: sel,
        patch: { exit: { preset: "fade", duration: 140, easing: "ease-out" } },
      }),
    ).rejects.toMatchObject({
      reason: "unchanged",
    });
    // A new preset replaces the old hidden-state utilities, not adds to them.
    await editMotion(dir, {
      src: sel,
      patch: { exit: { preset: "scale", duration: 140, easing: "ease-out" } },
    });
    expect(await file("src/Dialog.tsx")).toContain(
      `transition-discrete not-open:duration-140 not-open:opacity-0 not-open:scale-97"`,
    );
    expect((await file("src/Dialog.tsx")).match(/not-open:/g)).toHaveLength(3);
  });

  it("Tailwind: [hidden] and popover pick their own variant; unmounted and plain elements say why", async () => {
    await writeFile(path.join(dir, "src/app.css"), `@import "tailwindcss";\n`);
    await writeFile(
      path.join(dir, "src/H.tsx"),
      `export const H = () => <div hidden className="p-2">x</div>;\n`,
    );
    await editMotion(dir, {
      src: "src/H.tsx:1:24",
      patch: { exit: { preset: "rise", duration: 200, easing: "ease" } },
    });
    expect(await file("src/H.tsx")).toContain(
      `className="p-2 transition transition-discrete [&[hidden]]:duration-200 [&[hidden]]:ease-[ease] [&[hidden]]:opacity-0 [&[hidden]]:translate-y-2"`,
    );
    expect((await readMotion(dir, "src/H.tsx:1:24")).exit).toMatchObject({
      preset: "rise",
      supported: true,
    });
    await writeFile(
      path.join(dir, "src/P.tsx"),
      `export const P = () => <div popover="auto" className="p-2">x</div>;\n`,
    );
    await editMotion(dir, {
      src: "src/P.tsx:1:24",
      patch: { exit: { preset: "fade", duration: 200, easing: "ease-out" } },
    });
    expect(await file("src/P.tsx")).toContain(
      `transition-discrete not-open:duration-200 not-open:ease-out not-open:opacity-0"`,
    );
    const toast = `export const T = ({ open }: { open: boolean }) => <>{open && <div className="p-2">Saved</div>}</>;\n`;
    await writeFile(path.join(dir, "src/T.tsx"), toast);
    const at = `src/T.tsx:1:${toast.indexOf("<div") + 1}`;
    expect((await readMotion(dir, at)).exit).toMatchObject({
      supported: false,
      reason: expect.stringMatching(/removed by React/),
    });
    await expect(
      editMotion(dir, {
        src: at,
        patch: { exit: { preset: "fade", duration: 1, easing: "ease" } },
      }),
    ).rejects.toMatchObject({
      reason: "unsupported",
    });
    expect(await file("src/T.tsx")).toBe(toast);
    await writeFile(
      path.join(dir, "src/C.tsx"),
      `export const C = () => <div className="p-2">x</div>;\n`,
    );
    expect((await readMotion(dir, "src/C.tsx:1:24")).exit).toMatchObject({
      supported: false,
      reason: expect.stringMatching(/Nothing hides/),
    });
  });

  it("inline style refuses enter with why", async () => {
    await writeFile(
      path.join(dir, "src/C.tsx"),
      `export const C = () => <div style={{ color: "red" }}>x</div>;\n`,
    );
    const inline = await readMotion(dir, "src/C.tsx:1:24");
    expect(inline.enter).toMatchObject({
      writable: false,
      reason: expect.stringMatching(/@starting-style/),
    });
    await expect(
      editMotion(dir, {
        src: "src/C.tsx:1:24",
        patch: { enter: { preset: "fade", duration: 200, easing: "ease" } },
      }),
    ).rejects.toMatchObject({
      reason: "unsupported",
    });
  });

  it("Framer Motion: initial and exit are shown read-only", async () => {
    const src = `import { motion } from "framer-motion";\nexport const D = () => <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.22, ease: "easeOut" }}>x</motion.div>;\n`;
    await writeFile(path.join(dir, "src/D.tsx"), src);
    const read = await readMotion(dir, "src/D.tsx:2:24");
    expect(read.enter).toMatchObject({
      preset: "rise",
      from: { opacity: 0, transform: "translateY(8px)" },
      duration: 220,
      easing: "ease-out",
      writable: false,
    });
    expect(read.enter.reason).toMatch(/Framer Motion/);
    expect(read.exit).toMatchObject({
      preset: "fade",
      supported: true,
      writable: false,
    });
    await expect(
      editMotion(dir, {
        src: "src/D.tsx:2:24",
        patch: { enter: { preset: "fade", duration: 1, easing: "ease" } },
      }),
    ).rejects.toMatchObject({
      reason: "library",
    });
    expect(await file("src/D.tsx")).toBe(src);
  });
});
