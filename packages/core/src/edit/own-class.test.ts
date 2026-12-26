// A change by hand to one element whose class isn't its own (own-class.ts): it gets one, and the others stay.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { editStyleRule, StyleRuleError } from "../index.js";

let dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  dirs = [];
});

const page = (jsx: string, imports = `import "./app.css";`) => `${imports}\n\nexport const App = () => (\n  <main>\n${jsx}\n  </main>\n);\n`;
const CSS = `.roll {\n  padding: 16px;\n}\n\n.foot {\n  margin: 0;\n}\n`;

type Theme = "light" | "dark";

/** Edits the element that starts with `open`, and says what the two files are then. */
async function edit(
  jsx: string,
  css: string,
  open: string,
  prop: string,
  value: string,
  from: string,
  o: { sheet?: string; imports?: string; themes?: Theme[] } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "inspa-own-class-"));
  dirs.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  const sheet = join(root, "src", o.sheet ?? "app.css");
  const file = join(root, "src", "App.tsx");
  await writeFile(file, page(jsx, o.imports));
  await writeFile(sheet, css);
  const run = async (to: string, was: string, p = prop, themes = o.themes) => {
    const code = await readFile(file, "utf8");
    const before = code.slice(0, code.indexOf(open)).split("\n");
    await editStyleRule(root, { src: `src/App.tsx:${before.length}:${before.at(-1)!.length + 1}`, changes: [{ prop: p, value: to, from: was }], themes }, []);
    return { jsx: (await readFile(file, "utf8")).split("<main>\n")[1]!.split("\n  </main>")[0]!, css: await readFile(sheet, "utf8") };
  };
  return { ...(await run(value, from)), again: run };
}
const refused = (p: Promise<unknown>) =>
  p.then(
    () => "written",
    (e: unknown) => (e as StyleRuleError).reason,
  );

const TWO = `    <p className="roll">Rolls</p>\n    <p className="roll">Buns</p>`;

describe("a class of its own", () => {
  it("for one of several with the same class; the next change goes to the same rule", async () => {
    const r = await edit(TWO, CSS, `<p className="roll">Buns`, "padding", "30px", "16px");
    expect(r.jsx).toBe(`    <p className="roll">Rolls</p>\n    <p className="roll roll-buns">Buns</p>`);
    expect(r.css).toBe(CSS.replace("16px;\n}\n", "16px;\n}\n\n.roll.roll-buns {\n  padding: 30px;\n}\n"));
  });

  it("changes that rule from then on, whether it says the property yet or not", async () => {
    const jsx = TWO.replace(`"roll">Buns`, `"roll roll-buns">Buns`);
    const css = CSS.replace("16px;\n}\n", "16px;\n  margin: 2px;\n}\n\n.roll.roll-buns {\n  padding: 30px;\n}\n");
    const r = await edit(jsx, css, `<p className="roll roll-buns"`, "padding", "40px", "30px");
    expect(r.jsx).toBe(jsx);
    expect(r.css).toBe(css.replace("30px", "40px"));
    const next = await r.again("5px", "2px", "margin");
    expect(next.jsx).toBe(jsx);
    expect(next.css).toBe(css.replace("padding: 30px;", "padding: 40px;\n  margin: 5px;"));
  });

  it("for an element with no class, in the stylesheet of its file", async () => {
    const r = await edit(`    <h2>Our daily bread is here</h2>`, CSS, "<h2>", "letter-spacing", "2px", "normal");
    expect(r.jsx).toBe(`    <h2 className="heading-our-daily-bread">Our daily bread is here</h2>`);
    expect(r.css).toBe(`${CSS}\n.heading-our-daily-bread {\n  letter-spacing: 2px;\n}\n`);
  });

  it("a class only it has, with no rule yet, gets the rule", async () => {
    const r = await edit(`    <p className="intro">Hi</p>`, CSS, "<p", "letter-spacing", "2px", "normal");
    expect(r.jsx).toBe(`    <p className="intro">Hi</p>`);
    expect(r.css).toContain(".intro {\n  letter-spacing: 2px;\n}");
  });

  it("leaves it to the agent where another rule would win, a size has its own value, or the class is worked out", async () => {
    const go = (css: string, jsx = TWO, open = `<p className="roll">Buns`) => refused(edit(jsx, css, open, "padding", "30px", "16px"));
    expect(await go(`${CSS}main .roll.roll { padding: 16px }\n`)).toBe("shared");
    expect(await go(`${CSS}@media (min-width: 600px) { .roll { padding: 20px } }\n`)).toBe("shared");
    expect(await go(`${CSS}.roll { padding: 16px !important }\n`)).toBe("ambiguous");
    expect(await go(`${CSS}.foot p { padding: 16px }\n`, `    <p>Hi</p>`, "<p>")).toBe("no-class");
    expect(await go(CSS, "    <p className={`roll-${x}`}>Hi</p>", "<p")).toBe("no-class");
    expect(await go(CSS, `    <p {...props}>Hi</p>`, "<p")).toBe("no-class");
  });
});

describe("CSS modules", () => {
  const MODULE = { sheet: "App.module.css", imports: `import styles from "./App.module.css";` };

  it("changes the class's rule, also when the stylesheet spells it with dashes", async () => {
    const css = `.foot-note {\n  padding: 16px;\n}\n`;
    for (const jsx of [
      `    <p className={styles.footNote}>Hi</p>`,
      `    <p className={styles["foot-note"]}>Hi</p>`,
      `    <p className={clsx(styles.footNote, on && styles.on)}>Hi</p>`,
    ]) {
      const r = await edit(jsx, css, "<p", "padding", "30px", "16px", MODULE);
      expect(r.jsx).toBe(jsx);
      expect(r.css).toBe(css.replace("16px", "30px"));
    }
  });

  it("gives one of several a class of its own, however its className is written", async () => {
    const other = `    <p className={styles.roll}>Rolls</p>\n`;
    for (const [was, now] of [
      ["{styles.roll}", "{`${styles.roll} ${styles.rollBuns}`}"],
      ["{`${styles.roll} wide`}", "{`${styles.roll} wide ${styles.rollBuns}`}"],
      ["{clsx(styles.roll)}", "{clsx(styles.roll, styles.rollBuns)}"],
    ] as const) {
      const r = await edit(`${other}    <p className=${was}>Buns</p>`, CSS, `<p className=${was}>Buns`, "padding", "30px", "16px", MODULE);
      expect(r.jsx).toBe(`${other}    <p className=${now}>Buns</p>`);
      expect(r.css).toContain(".roll.rollBuns {\n  padding: 30px;\n}");
    }
    const bare = await edit(`    <h2>Hello</h2>`, CSS, "<h2>", "letter-spacing", "2px", "normal", MODULE);
    expect(bare.jsx).toBe(`    <h2 className={styles.headingHello}>Hello</h2>`);
  });

  it("counts a class another one is composed of as used", async () => {
    const css = `${CSS}.bun {\n  composes: roll;\n}\n`;
    const r = await edit(`    <p className={styles.roll}>Hi</p>`, css, "<p", "padding", "30px", "16px", MODULE);
    expect(r.css).toContain(".roll.rollHi {");
  });
});

describe("in the dark theme only", () => {
  const MEDIA = `${CSS}\n@media (prefers-color-scheme: dark) {\n  :root {\n    color: #eeeeee;\n  }\n}\n`;
  const CLASS = `${CSS}\n.dark .foot {\n  color: #eeeeee;\n}\n`;
  const BUNS = `    <p className="roll">Rolls</p>\n    <p className="roll roll-buns">Buns</p>`;

  it("one of several gets its own class with a dark rule, and later changes find it", async () => {
    const r = await edit(TWO, MEDIA, `<p className="roll">Buns`, "color", "#ff0000", "rgb(238, 238, 238)", { themes: ["dark"] });
    expect(r.jsx).toBe(BUNS);
    const dark = (decls: string) => `\n@media (prefers-color-scheme: dark) {\n  .roll.roll-buns {\n${decls}  }\n}\n`;
    expect(r.css).toBe(MEDIA.replace("16px;\n}\n", `16px;\n}\n${dark("    color: #ff0000;\n")}`));
  });

  it("changes the dark rule again, and a light change goes to a rule before it", async () => {
    const dark = (decls: string) => `\n@media (prefers-color-scheme: dark) {\n  .roll.roll-buns {\n${decls}  }\n}\n`;
    const at = (between: string) => MEDIA.replace("16px;\n}\n", `16px;\n}\n${between}`);
    const r = await edit(BUNS, at(dark("    color: #ff0000;\n")), `<p className="roll roll-buns">`, "color", "#00ff00", "rgb(255, 0, 0)", { themes: ["dark"] });
    expect(r.jsx).toBe(BUNS);
    expect(r.css).toBe(at(dark("    color: #00ff00;\n")));
    const more = await r.again("#111111", "rgba(0, 0, 0, 0)", "background-color");
    expect(more.css).toBe(at(dark("    color: #00ff00;\n    background-color: #111111;\n")));
    const light = await r.again("#0000ff", "rgb(0, 0, 0)", "color", ["light"]);
    expect(light.jsx).toBe(BUNS);
    expect(light.css).toBe(at(`\n.roll.roll-buns {\n  color: #0000ff;\n}\n${dark("    color: #00ff00;\n    background-color: #111111;\n")}`));
  });

  it("writes the way the project does: a .dark class", async () => {
    const r = await edit(TWO, CLASS, `<p className="roll">Buns`, "color", "#ff0000", "rgb(238, 238, 238)", { themes: ["dark"] });
    expect(r.css).toContain(".dark .roll.roll-buns {\n  color: #ff0000;\n}");
    const next = await edit(BUNS, r.css, `<p className="roll roll-buns">`, "color", "#00ff00", "rgb(255, 0, 0)", { themes: ["dark"] });
    expect(next.css).toBe(r.css.replace("#ff0000", "#00ff00"));
  });

  it("wins over a dark rule all of them share", async () => {
    for (const shared of [
      `${CSS}\n.dark .roll {\n  color: #eeeeee;\n}\n`,
      `${CSS}\n@media (prefers-color-scheme: dark) {\n  .roll {\n    color: #eeeeee;\n  }\n}\n`,
    ]) {
      const r = await edit(TWO, shared, `<p className="roll">Buns`, "color", "#ff0000", "rgb(238, 238, 238)", { themes: ["dark"] });
      expect(r.jsx).toBe(BUNS);
      expect(r.css).toContain("color: #eeeeee;");
      expect(r.css).toContain(".roll.roll-buns {");
    }
  });

  it("an element with no class: the light rule goes before its dark one", async () => {
    const r = await edit(`    <h2>Hello</h2>`, MEDIA, "<h2>", "color", "#ff0000", "rgb(238, 238, 238)", { themes: ["dark"] });
    expect(r.jsx).toBe(`    <h2 className="heading-hello">Hello</h2>`);
    const light = await edit(r.jsx, r.css, "<h2", "color", "#0000ff", "rgb(0, 0, 0)", { themes: ["light"] });
    expect(light.jsx).toBe(r.jsx);
    expect(light.css.indexOf(".heading-hello {\n  color: #0000ff;")).toBeGreaterThan(0);
    expect(light.css.indexOf("#0000ff")).toBeLessThan(light.css.indexOf("#ff0000"));
  });

  it("stays with the agent when the project has no dark theme", async () => {
    expect(await refused(edit(TWO, CSS, `<p className="roll">Buns`, "color", "#ff0000", "rgb(0, 0, 0)", { themes: ["dark"] }))).toBe("no-dark");
  });
});
