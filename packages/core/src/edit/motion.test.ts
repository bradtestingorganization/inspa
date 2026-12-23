import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editMotion, MotionError, type MotionPatch, parseMotionPatch, readMotion } from "./motion.js";
import { formatTransition, parseTransition, springEasing } from "./motion-values.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "inspa-motion-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const put = async (file: string, text: string) => {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), text);
};
const get = (file: string) => readFile(path.join(root, file), "utf8");
/** `file:line:col` of the first `needle`. */
const at = async (file: string, needle: string) => {
  const before = (await get(file)).split(needle)[0]!.split("\n");
  return `${file}:${before.length}:${before.at(-1)!.length + 1}`;
};
const slow = { duration: 400, easing: "ease-out" };

describe("shorthands and checks", () => {
  it("parses and formats transitions", () => {
    expect(parseTransition("background-color 0.2s ease-out, transform 140ms cubic-bezier(.2, .8, .2, 1) 40ms")).toEqual([
      { property: "background-color", durationMs: 200, easing: "ease-out", delayMs: 0 },
      { property: "transform", durationMs: 140, easing: "cubic-bezier(.2, .8, .2, 1)", delayMs: 40 },
    ]);
    expect(parseTransition("none")).toEqual([]);
    expect(formatTransition([{ property: "opacity", durationMs: 200, easing: "ease-out", delayMs: 0 }])).toBe("opacity 200ms ease-out");
    expect(springEasing("spring.pick")!.easing).toMatch(/^linear\(0, .*, 1\)$/);
  });

  it("refuses values that could break out of a declaration or a class", () => {
    for (const patch of [
      {},
      { transition: [{ property: "color", durationMs: 1, easing: "ease; } body { color: red" }] },
      { transition: [{ property: "color", durationMs: 1, easing: "linear(0, 1)] evil" }] },
      { transition: [{ property: "color", durationMs: -1, easing: "ease" }] },
      { states: { hover: [{ prop: "color", value: "red; }" }] } },
      { states: { pressed: [{ prop: "color", value: "red" }] } },
      { enter: { preset: "toString", duration: 1, easing: "ease" } },
      { enter: { preset: "fade", duration: 1, easing: 'ease" onclick="x' } },
      { hover: "explode" },
    ])
      expect(() => parseMotionPatch(patch), JSON.stringify(patch)).toThrow(MotionError);
  });
});

describe("plain CSS", () => {
  const CSS = `.hero {\n  color: red;\n}\n\n.other {\n  color: blue;\n}\n`;
  beforeEach(async () => {
    await put("src/Hero.tsx", `import "./hero.css";\nexport const Hero = () => <h1 className="hero">Hi</h1>;\n`);
    await put("src/hero.css", CSS);
  });
  const edit = async (patch: MotionPatch, all?: boolean) => editMotion(root, { src: await at("src/Hero.tsx", "<h1"), patch, ...(all ? { all } : {}) });

  it("an entrance is keyframes inside the reduced motion query; none puts the file back byte for byte", async () => {
    const r = await edit({ enter: { preset: "slide-up", ...slow } });
    expect(await get("src/hero.css")).toBe(
      `.hero {\n  color: red;\n}\n\n@media (prefers-reduced-motion: no-preference) {\n  .hero {\n    animation: appear-slide-up 400ms ease-out backwards;\n  }\n}\n\n@keyframes appear-slide-up {\n  from {\n    opacity: 0;\n    translate: 0 16px;\n  }\n}\n\n.other {\n  color: blue;\n}\n`,
    );
    expect(r.after.enter).toMatchObject({ preset: "slide-up", duration: 400, easing: "ease-out", delay: 0, writable: true });
    // Another look replaces the keyframes; the timing alone keeps them.
    await edit({ enter: { preset: "pop", ...slow } });
    expect(await get("src/hero.css")).not.toContain("slide-up");
    const timed = await edit({ enter: { duration: 800, easing: "linear", delay: 100 } });
    expect(timed.after.enter).toMatchObject({ preset: "pop", duration: 800, easing: "linear", delay: 100 });
    await edit({ enter: null });
    expect(await get("src/hero.css")).toBe(CSS);
  });

  it("a hover effect is made smooth, keeps the hover colour that is there, and comes off alone", async () => {
    await put("src/hero.css", CSS.replace("\n\n.other", "\n\n.hero:hover {\n  color: green;\n}\n\n.other"));
    const before = await get("src/hero.css");
    expect((await readMotion(root, await at("src/Hero.tsx", "<h1"))).hover).toEqual({ preset: "none", others: true });
    const r = await edit({ hover: "lift" });
    const css = await get("src/hero.css");
    expect(css).toContain("transition: all 200ms ease-out;");
    expect(css).toContain("@media (prefers-reduced-motion: no-preference) {\n  .hero:hover {\n    translate: 0 -2px;\n  }\n}");
    expect(r.after.hover).toEqual({ preset: "lift", others: true });
    expect((await edit({ hover: "dim" })).after.hover.preset).toBe("dim");
    await edit({ hover: null, transition: [] });
    expect(await get("src/hero.css")).toBe(before);
  });

  it("the entrance and the hover share one query and come off one at a time", async () => {
    await edit({ enter: { preset: "fade", ...slow } });
    const entrance = await get("src/hero.css");
    await edit({ hover: "grow" });
    expect((await get("src/hero.css")).match(/@media/g)).toHaveLength(1);
    await edit({ hover: null, transition: [] });
    expect(await get("src/hero.css")).toBe(entrance);
  });

  it("an entrance already written with @starting-style is read, and replaced by a new pick", async () => {
    await put("src/hero.css", `.hero {\n  transition: opacity 300ms ease;\n}\n\n@starting-style {\n  .hero {\n    opacity: 0;\n  }\n}\n`);
    expect((await readMotion(root, await at("src/Hero.tsx", "<h1"))).enter).toMatchObject({ preset: "fade", duration: 300 });
    await edit({ enter: { preset: "scale", ...slow } });
    expect(await get("src/hero.css")).not.toContain("@starting-style");
  });

  it("a spinner is left alone, with why", async () => {
    await put("src/hero.css", `.hero {\n  animation: spin 1s linear infinite;\n}\n`);
    expect((await readMotion(root, await at("src/Hero.tsx", "<h1"))).enter).toMatchObject({ writable: false, reason: expect.stringMatching(/never stops/) });
    await expect(edit({ enter: { preset: "fade", ...slow } })).rejects.toThrow(MotionError);
  });

  it("a class other elements have too stays as it is: this one gets its own, which goes with its last motion", async () => {
    const TSX = `import "./hero.css";\nexport const Hero = () => (\n  <>\n    <h1 className="hero">A</h1>\n    <h2 className="hero">B</h2>\n  </>\n);\n`;
    await put("src/Hero.tsx", TSX);
    await edit({ enter: { preset: "fade", ...slow } });
    expect(await get("src/Hero.tsx")).toContain(`<h1 className="hero h1-motion">A</h1>\n    <h2 className="hero">B</h2>`);
    expect(await get("src/hero.css")).toContain("  .hero.h1-motion {\n    animation: appear-fade");
    await edit({ enter: null });
    expect(await get("src/Hero.tsx")).toBe(TSX);
    expect(await get("src/hero.css")).toBe(CSS);
    await edit({ enter: { preset: "fade", ...slow } }, true);
    expect(await get("src/Hero.tsx")).toBe(TSX);
    expect(await get("src/hero.css")).toContain("  .hero {\n    animation: appear-fade");
  });

  it("one use of a component gets a class of its own that wins over the component's", async () => {
    await put(
      "src/Button.tsx",
      `import "./button.css";\nexport function Button({ className, ...p }) {\n  return <button className={["btn", className].join(" ")} {...p} />;\n}\n`,
    );
    await put("src/button.css", `.btn {\n  transition: color 100ms ease;\n}\n`);
    await put("src/Page.tsx", `import { Button } from "./Button";\nexport const Page = () => <><Button>Go</Button><Button>Stay</Button></>;\n`);
    const target = { src: await at("src/Page.tsx", "<Button>Go"), definition: await at("src/Button.tsx", "<button") };
    expect((await readMotion(root, target)).transition).toMatchObject([{ property: "color", durationMs: 100 }]);
    const r = await editMotion(root, { ...target, patch: { hover: "grow" } });
    expect(await get("src/Page.tsx")).toContain(`<Button className="button-motion">Go</Button><Button>Stay</Button>`);
    expect(await get("src/button.css")).toContain(".btn.button-motion {\n  transition: color 100ms ease, scale 100ms ease;\n}");
    expect(r.after.hover.preset).toBe("grow");
    // Every use: the component's own class.
    await editMotion(root, { src: target.definition, all: true, patch: { enter: { preset: "fade", ...slow } } });
    expect(await get("src/button.css")).toContain("  .btn {\n    animation: appear-fade");
  });

  it("a component that takes no class: its only use changes the component, one of many says so", async () => {
    await put("src/Page.tsx", `import { Hero } from "./Hero";\nexport const Page = () => <Hero />;\n`);
    const target = { src: await at("src/Page.tsx", "<Hero"), definition: await at("src/Hero.tsx", "<h1") };
    await editMotion(root, { ...target, patch: { hover: "dim" } });
    expect(await get("src/hero.css")).toContain(".hero:hover {\n  opacity: 0.8;\n}");
    await put("src/Page.tsx", `import { Hero } from "./Hero";\nexport const Page = () => <><Hero /><Hero /></>;\n`);
    expect(await readMotion(root, { ...target, src: await at("src/Page.tsx", "<Hero") })).toMatchObject({
      writable: false,
      why: expect.stringMatching(/All uses/),
    });
  });

  it("CSS modules write the module's rule", async () => {
    await put("src/B.tsx", `import styles from "./B.module.css";\nexport const B = () => <button className={styles.button}>x</button>;\n`);
    await put("src/B.module.css", `.button {\n  color: red;\n}\n`);
    await editMotion(root, { src: await at("src/B.tsx", "<button"), patch: { enter: { preset: "fade", ...slow } } });
    expect(await get("src/B.module.css")).toContain("@keyframes appear-fade");
  });

  it("a dialog leaves through its closed state; what React takes away, or never leaves, says so", async () => {
    await put(
      "src/Hero.tsx",
      `import "./hero.css";\nexport const D = ({ on }) => (\n  <>\n    <dialog className="hero">x</dialog>\n    {on && <p className="other">y</p>}\n  </>\n);\n`,
    );
    const src = await at("src/Hero.tsx", "<dialog");
    const r = await editMotion(root, { src, patch: { exit: { preset: "slide-down", duration: 160, easing: "ease-in" } } });
    expect(await get("src/hero.css")).toContain(
      "@media (prefers-reduced-motion: no-preference) {\n  .hero:not([open]) {\n    opacity: 0;\n    translate: 0 16px;\n    transition: opacity 160ms ease-in, translate 160ms ease-in, display 160ms ease-in allow-discrete, overlay 160ms ease-in allow-discrete;\n  }\n}",
    );
    expect(r.after.exit).toMatchObject({ preset: "slide-down", duration: 160, supported: true });
    await editMotion(root, { src, patch: { exit: null } });
    expect(await get("src/hero.css")).toBe(CSS);
    const gone = await readMotion(root, await at("src/Hero.tsx", "<p"));
    expect(gone.exit).toMatchObject({ supported: false, writable: false, reason: expect.stringMatching(/takes this away/) });
    expect(gone.enter.writable).toBe(true);
  });

  it("Framer Motion is read-only with why", async () => {
    await put("src/F.tsx", `import { motion } from "framer-motion";\nexport const F = () => <motion.div animate={{ x: 1 }}>x</motion.div>;\n`);
    const src = await at("src/F.tsx", "<motion");
    expect(await readMotion(root, src)).toMatchObject({ system: "library", writable: false, why: expect.stringMatching(/Framer Motion/) });
    await expect(editMotion(root, { src, patch: { hover: "lift" } })).rejects.toMatchObject({ reason: "library" });
  });
});

describe("plain pages", () => {
  const PAGE = `<!DOCTYPE html>\n<html>\n  <head>\n    <style>\n      .gradient {\n        color: red;\n      }\n    </style>\n  </head>\n  <body>\n    <h1 class="big bold" data-x=1>Hi</h1>\n    <img src="a.png">\n  </body>\n</html>\n`;
  beforeEach(() => put("index.html", PAGE));

  it("write in the page's own style, with a class of the element's own, and take both away again", async () => {
    const src = await at("index.html", "<h1");
    const r = await editMotion(root, { src, patch: { enter: { preset: "fade", ...slow } } });
    const page = await get("index.html");
    expect(r.after.movedTo).toBe(await at("index.html", "<h1"));
    expect(page).toContain(`<h1 class="big bold h1-motion" data-x=1>`);
    expect(page.indexOf("@keyframes appear-fade")).toBeLessThan(page.indexOf("</style>"));
    expect(r.after.enter.preset).toBe("fade");
    // The element moved down with its style: its place is read again.
    await editMotion(root, { src: await at("index.html", "<h1"), patch: { enter: null } });
    expect(await get("index.html")).toBe(PAGE);
  });

  it("Windows line ends stay, there and back", async () => {
    const page = PAGE.replace(/\n/g, "\r\n");
    await put("index.html", page);
    const src = await at("index.html", "<h1");
    const r = await editMotion(root, { src, patch: { enter: { preset: "fade", ...slow } } });
    expect(await get("index.html")).not.toMatch(/[^\r]\n/);
    expect(r.after.movedTo).toBe(await at("index.html", "<h1"));
    await editMotion(root, { src: r.after.movedTo!, patch: { enter: null } });
    expect(await get("index.html")).toBe(page);
  });

  it("an element with no class, a linked stylesheet, and a page with no style yet", async () => {
    await put("index.html", PAGE.replace("<style>", `<link rel="stylesheet" href="./css/site.css">\n    <style>`).replace(/<style>[\s\S]*<\/style>\n/, "\n"));
    await put("css/site.css", "body {\n  margin: 0;\n}\n");
    await editMotion(root, { src: await at("index.html", "<img"), patch: { hover: "grow" } });
    expect(await get("index.html")).toContain(`<img class="img-motion" src="a.png">`);
    expect(await get("css/site.css")).toContain(".img-motion {\n  transition: all 200ms ease-out;\n}");
    await put("bare.html", "<html><head></head><body><p>x</p></body></html>");
    await editMotion(root, { src: await at("bare.html", "<p>"), patch: { enter: { preset: "fade", ...slow } } });
    expect(await get("bare.html")).toMatch(/<head><style>\n@media[\s\S]*<\/style>\n<\/head><body><p class="p-motion">/);
  });
});

describe("Tailwind", () => {
  const GLOBALS = `@import "tailwindcss";\n`;
  beforeEach(async () => {
    await put("package.json", `{"dependencies":{"tailwindcss":"4"}}`);
    await put("src/index.css", GLOBALS);
    await put("src/A.tsx", `export const A = () => <h1 className="text-xl transition-colors duration-300 hover:text-red-500">Hi</h1>;\n`);
  });
  const edit = async (patch: MotionPatch) => editMotion(root, { src: await at("src/A.tsx", "<h1"), patch });

  it("an entrance is one class and its keyframes, apart from the hover's own speed; none takes both away", async () => {
    const before = await get("src/A.tsx");
    const r = await edit({ enter: { preset: "slide-up", ...slow, delay: 100 } });
    expect(await get("src/A.tsx")).toContain(`hover:text-red-500 motion-safe:animate-[appear-slide-up_400ms_ease-out_100ms_backwards]"`);
    expect(await get("src/index.css")).toBe(`${GLOBALS}\n@keyframes appear-slide-up {\n  from {\n    opacity: 0;\n    transform: translateY(16px);\n  }\n}\n`);
    expect(r.after.enter).toMatchObject({ preset: "slide-up", duration: 400, delay: 100 });
    expect(r.after.transition).toEqual([{ property: "colors", durationMs: 300, easing: "cubic-bezier(0.4, 0, 0.2, 1)", delayMs: 0 }]);
    await edit({ enter: null });
    expect(await get("src/A.tsx")).toBe(before);
    expect(await get("src/index.css")).toBe(GLOBALS);
  });

  it("with tw-animate-css, its own classes and no keyframes of ours", async () => {
    await put("src/index.css", `@import "tailwindcss";\n@import "tw-animate-css";\n`);
    const r = await edit({ enter: { preset: "scale", ...slow } });
    expect(r.files).toEqual(["src/A.tsx"]);
    expect(await get("src/A.tsx")).toContain("motion-safe:animate-[enter_400ms_ease-out_backwards] motion-safe:fade-in-0 motion-safe:zoom-in-95");
    expect((await edit({ enter: { duration: 200, easing: "linear" } })).after.enter).toMatchObject({ preset: "scale", duration: 200, easing: "linear" });
  });

  it("a component's own open and closed conditions are read and kept", async () => {
    await put("src/index.css", `@import "tailwindcss";\n@import "tw-animate-css";\n`);
    await put(
      "src/A.tsx",
      `export const A = () => <h1 className={cn("fixed duration-200 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0", x)}>Hi</h1>;\n`,
    );
    const src = await at("src/A.tsx", "<h1");
    expect(await readMotion(root, src)).toMatchObject({ enter: { preset: "fade", duration: 200 }, exit: { preset: "fade", supported: true } });
    await edit({ exit: { preset: "scale", duration: 160, easing: "ease-in" } });
    const code = await get("src/A.tsx");
    expect(code).toContain("data-[state=closed]:animate-[exit_160ms_ease-in_forwards] data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95");
    expect(code).toContain("data-[state=open]:animate-in data-[state=open]:fade-in-0");
  });

  it("a hover effect widens a transition that wouldn't cover it, at its own speed", async () => {
    await edit({ hover: "lift" });
    expect(await get("src/A.tsx")).toContain(`"text-xl transition duration-300 hover:text-red-500 motion-safe:hover:-translate-y-0.5"`);
    expect((await edit({ hover: null })).after.hover).toEqual({ preset: "none", others: true });
  });

  it("a popover leaves through not-open:, all of it under that condition", async () => {
    await put("src/A.tsx", `export const A = () => <div popover="auto" className="p-4">Hi</div>;\n`);
    const src = await at("src/A.tsx", "<div");
    const before = await get("src/A.tsx");
    const r = await editMotion(root, { src, patch: { exit: { preset: "pop", duration: 160, easing: "ease-in" } } });
    expect(await get("src/A.tsx")).toContain("motion-safe:not-open:transition-all motion-safe:not-open:transition-discrete motion-safe:not-open:duration-160");
    expect(r.after.exit).toMatchObject({ preset: "pop", duration: 160, easing: "ease-in" });
    await editMotion(root, { src, patch: { exit: null } });
    expect(await get("src/A.tsx")).toBe(before);
  });

  it("elements with no class, a template, or a call around variants", async () => {
    await put(
      "src/A.tsx",
      "export const A = () => <><h1>a</h1><h2 className={`p-1 ${x}`}>b</h2><h3 className={cn(buttonVariants({ size, className }))}>c</h3></>;\n",
    );
    for (const tag of ["<h1", "<h2", "<h3"])
      await editMotion(root, { src: await at("src/A.tsx", tag), patch: { hover: "dim", transition: [] } }).catch(() =>
        editMotion(root, { src: "x", patch: {} }),
      );
    const code = await get("src/A.tsx");
    expect(code).toContain(`<h1 className="hover:opacity-80">`);
    expect(code).toContain("<h2 className={`p-1 hover:opacity-80 ${x}`}>");
    expect(code).toContain(`cn(buttonVariants({ size, className }), "hover:opacity-80")`);
  });

  it("Tailwind 3 takes classes it has", async () => {
    await put("tailwind.config.js", "module.exports = {};\n");
    await put("src/index.css", "@tailwind base;\n@tailwind utilities;\n");
    await put("src/A.tsx", `export const A = () => <dialog className="p-4">Hi</dialog>;\n`);
    const src = await at("src/A.tsx", "<dialog");
    await editMotion(root, { src, patch: { enter: { preset: "scale", ...slow }, exit: { preset: "fade", duration: 160, easing: "ease-in" } } });
    expect(await get("src/A.tsx")).toContain("motion-safe:[&:not([open])]:[transition-behavior:allow-discrete]");
    expect(await get("src/index.css")).toContain("    scale: 0.95;");
    expect(await readMotion(root, src)).toMatchObject({ enter: { preset: "scale" }, exit: { preset: "fade", duration: 160 } });
  });
});
