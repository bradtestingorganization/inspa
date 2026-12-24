import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendDeclaration,
  declarationsOf,
  parseStyleRuleEdit,
  rendersAs,
  staticClasses,
  StyleRuleError,
  styleRuleEditSummary,
  topLevelRules,
} from "../index.js";
import { editOwnRule as editStyleRule } from "./style-rule.js";

const TOKENS = [
  { name: "--space-2", value: "8px" },
  { name: "--space-3", value: "12px" },
  { name: "--space-4", value: "16px" },
  { name: "--color-ink", value: "#0e0f12" },
  { name: "--color-danger", value: "#b42318" },
  { name: "--font-weight-medium", value: "500" },
  { name: "--font-weight-semibold", value: "600" },
  { name: "--radius-md", value: "8px" },
];

const CARD_TSX = `import "./Card.css";

export function Card({ title }: { title: string }) {
  return (
    <section className="card">
      <h2 className="card-title">{title}</h2>
      <p className={cn("card-body", muted && "is-muted")}>Body</p>
      <span className={styles.badge}>New</span>
      <footer style={{ padding: 4 }} className="card-foot">Foot</footer>
      <em>plain</em>
    </section>
  );
}
`;

const CARD_CSS = `/* The card. padding: 99px; in a comment is not a declaration */
.card {
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-md);
  background: #ffffff;
}

.card-title {
  padding: var(--space-2);
  color: var(--color-ink);
  font-weight: var(--font-weight-medium);
}

.card-body { margin: 8px; }

.card-foot {
  padding: var(--space-2);
}

@media (max-width: 600px) {
  .card-title { padding: var(--space-4); }
}
`;

let dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  dirs = [];
});

async function project(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "inspa-style-rule-"));
  dirs.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  const all = { "src/Card.tsx": CARD_TSX, "src/Card.css": CARD_CSS, ...files };
  for (const [name, text] of Object.entries(all)) await writeFile(join(root, name), text);
  return root;
}

const TITLE = "src/Card.tsx:6:7";
const CARD = "src/Card.tsx:5:5";
const BODY = "src/Card.tsx:7:7";

async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(StyleRuleError);
    return (e as StyleRuleError).reason;
  }
  return "written";
}

describe("style rule helpers (#1373)", () => {
  it("reads the classes of a static className, and refuses the rest", () => {
    expect(staticClasses(CARD_TSX, "src/Card.tsx", 6, 7)).toEqual({ tag: "h2", classes: ["card-title"] });
    expect(staticClasses(CARD_TSX, "src/Card.tsx", 7, 7).classes).toEqual(["card-body"]); // cn(): its plain strings
    const why = (line: number, col: number) => {
      try {
        staticClasses(CARD_TSX, "src/Card.tsx", line, col);
      } catch (e) {
        return (e as StyleRuleError).reason;
      }
      return "ok";
    };
    expect(why(8, 7)).toBe("no-class"); // styles.badge
    expect(why(9, 7)).toBe("mismatch"); // inline style
    expect(why(10, 7)).toBe("no-class"); // no className
    expect(why(40, 1)).toBe("not-found");
  });

  it("finds top-level rules only, and their declarations", () => {
    const rules = topLevelRules(CARD_CSS);
    expect(rules.map((r) => r.selector)).toEqual([".card", ".card-title", ".card-body", ".card-foot"]);
    const body = CARD_CSS.slice(rules[0]!.bodyStart, rules[0]!.close);
    expect(declarationsOf(body).map((d) => [d.prop, d.value])).toEqual([
      ["padding", "var(--space-2) var(--space-4)"],
      ["border-radius", "var(--radius-md)"],
      ["background", "#ffffff"],
    ]);
    expect(topLevelRules(".a { color: red; &:hover { color: blue; } }")[0]!.nested).toBe(true);
    expect(declarationsOf('content: "a;b"; /* x: y; */ color: rgb(1, 2, 3)').map((d) => d.prop)).toEqual(["content", "color"]);
  });

  it("adds a declaration in the body's own style", () => {
    expect(appendDeclaration("\n  color: red;\n", "font-weight", "600")).toBe("\n  color: red;\n  font-weight: 600;\n");
    expect(appendDeclaration(" margin: 8px; ", "color", "red")).toBe(" margin: 8px; color: red; ");
    expect(appendDeclaration("\n\tcolor: red\n", "gap", "4px")).toBe("\n\tcolor: red;\n\tgap: 4px;\n");
  });

  it("compares a declared value with what the browser computed", () => {
    expect(rendersAs("font-family", "'Open  Sans',Georgia, serif", '"Open Sans", Georgia, serif', TOKENS)).toBe(true);
    expect(rendersAs("font-family", "Lora, serif", "Georgia, serif", TOKENS)).toBe(false);
    expect(rendersAs("padding", "var(--space-2)", "8px", TOKENS)).toBe(true);
    expect(rendersAs("padding", "var(--space-2) var(--space-4)", "8px 16px", TOKENS)).toBe(true);
    expect(rendersAs("padding", "8px 16px 8px 16px", "8px 16px", TOKENS)).toBe(true);
    expect(rendersAs("padding", "0.5rem", "8px", TOKENS)).toBe(true);
    expect(rendersAs("padding", "var(--space-4)", "8px", TOKENS)).toBe(false);
    expect(rendersAs("padding", "var(--unknown)", "8px", TOKENS)).toBe(false);
    expect(rendersAs("padding", "var(--unknown, 8px)", "8px", TOKENS)).toBe(true);
    expect(rendersAs("padding", "8px !important", "8px", TOKENS)).toBe(false);
    expect(rendersAs("color", "var(--color-ink)", "rgb(14, 15, 18)", TOKENS)).toBe(true);
    expect(rendersAs("color", "#0E0F12", "rgb(14, 15, 18)", TOKENS)).toBe(true);
    expect(rendersAs("color", "var(--color-danger)", "rgb(14, 15, 18)", TOKENS)).toBe(false);
    expect(rendersAs("font-weight", "bold", "700", TOKENS)).toBe(true);
    expect(rendersAs("font-weight", "var(--font-weight-medium)", "500", TOKENS)).toBe(true);
    expect(rendersAs("line-height", "1.5", "21px", TOKENS)).toBe(false); // can't tell without the font size
    expect(rendersAs("line-height", "1.5", "21px", TOKENS, "14px")).toBe(true);
    expect(rendersAs("line-height", "150%", "21px", TOKENS, "14px")).toBe(true);
    expect(rendersAs("line-height", "1.5", "24px", TOKENS, "14px")).toBe(false);
    expect(rendersAs("line-height", "21px", "21px", TOKENS, "14px")).toBe(true);
    expect(rendersAs("padding", "0.5em 1em", "7px 14px", TOKENS, "14px")).toBe(true);
    // Its own font size is measured by its parent's.
    expect(rendersAs("font-size", "1em", "14px", TOKENS, "14px")).toBe(false);
    expect(rendersAs("gap", "var(--space-2)", "8px 8px", TOKENS)).toBe(true);
  });

  it("validates the request body", () => {
    expect(parseStyleRuleEdit({ src: TITLE, changes: [{ prop: "padding", value: "var(--space-3)", from: "8px", token: "--space-3" }] })).toEqual({
      src: TITLE,
      changes: [{ prop: "padding", value: "var(--space-3)", from: "8px", token: "--space-3" }],
    });
    expect(() => parseStyleRuleEdit({ src: TITLE, changes: [] })).toThrow(/changes/);
    expect(() => parseStyleRuleEdit({ src: TITLE, changes: [{ prop: "padding", value: "8px" }] })).toThrow(/from/);
    expect(() => parseStyleRuleEdit({ src: TITLE, changes: [{ prop: "padding", value: "8px; } body { display: none", from: "8px" }] })).toThrow(/value/);
    expect(() => parseStyleRuleEdit({ src: TITLE, changes: [{ prop: "Padding{", value: "8px", from: "8px" }] })).toThrow(/property/);
  });
});

describe("editStyleRule (#1373)", () => {
  it("steps a token in the element's own rule; nothing else in the file changes", async () => {
    const root = await project();
    const res = await editStyleRule(root, { src: TITLE, changes: [{ prop: "padding", value: "var(--space-3)", token: "--space-3", from: "8px" }] }, TOKENS);
    expect(res.files).toEqual(["src/Card.css"]);
    expect(res.changes).toEqual([{ prop: "padding", file: "src/Card.css", selector: ".card-title", before: "var(--space-2)", after: "var(--space-3)" }]);
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toBe(
      CARD_CSS.replace(".card-title {\n  padding: var(--space-2);", ".card-title {\n  padding: var(--space-3);"),
    );
    expect(res.diffs[0]!.file).toBe("src/Card.css");
    expect(styleRuleEditSummary(res)).toBe(".card-title padding: var(--space-2) → var(--space-3) (Card.css)");
  });

  it("sets a named token, comparing colours by value", async () => {
    const root = await project();
    const res = await editStyleRule(root, { src: TITLE, changes: [{ prop: "color", value: "var(--color-danger)", from: "rgb(14, 15, 18)" }] }, TOKENS);
    expect(res.changes[0]).toMatchObject({ before: "var(--color-ink)", after: "var(--color-danger)" });
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toContain("  color: var(--color-danger);\n  font-weight: var(--font-weight-medium);");
  });

  it("steps each side of a shorthand", async () => {
    const root = await project();
    await editStyleRule(root, { src: CARD, changes: [{ prop: "padding", value: "var(--space-3) var(--space-4)", from: "8px 16px" }] }, TOKENS);
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toContain(".card {\n  padding: var(--space-3) var(--space-4);");
  });

  it("writes a background colour into the background shorthand that sets it", async () => {
    const root = await project();
    const res = await editStyleRule(
      root,
      { src: CARD, changes: [{ prop: "background-color", value: "var(--color-danger)", from: "rgb(255, 255, 255)" }] },
      TOKENS,
    );
    expect(res.changes[0]).toMatchObject({ prop: "background", before: "#ffffff" });
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toContain("  background: var(--color-danger);\n}");
  });

  it("adds an inherited property the rule doesn't set yet", async () => {
    const root = await project();
    const res = await editStyleRule(root, { src: TITLE, changes: [{ prop: "font-size", value: "var(--font-size-lg)", from: "14px" }] }, TOKENS);
    expect(res.changes[0]).toMatchObject({ selector: ".card-title", before: null });
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toContain("  font-weight: var(--font-weight-medium);\n  font-size: var(--font-size-lg);\n}");
    expect(styleRuleEditSummary(res)).toBe(".card-title font-size: var(--font-size-lg) (Card.css)");
  });

  it("adds a property no other rule sets on the element, by its class or its tag", async () => {
    const change = (from: string) => ({ src: TITLE, changes: [{ prop: "border-radius", value: "var(--radius-md)", from }] });
    for (const other of [
      ".card h2 { border-radius: 4px; }",
      ".card > * { border-radius: 4px; }",
      ".card-title.big { border-radius: 4px; }",
      "h2, .card h2 { border-radius: 4px }",
    ])
      expect(await reason(editStyleRule(await project({ "src/Card.css": `${CARD_CSS}${other}\n` }), change("4px"), TOKENS))).toBe("no-rule");
    // The browser's own look, a plain `h2` rule, or a rule for something else doesn't win over the class.
    for (const other of ["", "h2 { border-radius: 4px; }", ".card h3 { border-radius: 4px; }", ".card h2 .icon { border-radius: 4px; }"]) {
      const root = await project({ "src/Card.css": `${CARD_CSS}${other}\n` });
      expect(await reason(editStyleRule(root, change("4px"), TOKENS))).toBe("written");
      expect(await readFile(join(root, "src/Card.css"), "utf8")).toContain("  border-radius: var(--radius-md);\n}\n\n.card-body");
    }
    // A class the project's own stylesheets don't have can be a library's.
    const lib = await project({ "src/Card.tsx": CARD_TSX.replace('"card-title"', '"card-title btn"') });
    expect(await reason(editStyleRule(lib, change("4px"), TOKENS))).toBe("no-rule");
  });

  it("changes one part of a border, or all of them, whatever their order", async () => {
    const border = async (css: string, ...changes: Array<[string, string, string]>) => {
      const root = await project({ "src/Card.css": `.card-title { border: ${css}; }\n` });
      const did = await reason(
        editStyleRule(root, { src: TITLE, changes: changes.map(([prop, value, from]) => ({ prop: `border-${prop}`, value, from })) }, TOKENS),
      );
      return did === "written" ? /border: (.*);/.exec(await readFile(join(root, "src/Card.css"), "utf8"))![1] : did;
    };
    expect(await border("1px solid var(--color-ink)", ["color", "var(--color-danger)", "rgb(14, 15, 18)"])).toBe("1px solid var(--color-danger)");
    expect(await border("solid #0e0f12 1px", ["width", "2px", "1px"])).toBe("2px solid #0e0f12");
    expect(await border("1px solid red", ["width", "0px", "1px"])).toBe("0px solid red");
    expect(await border("none", ["width", "1px", "0px"], ["style", "solid", "none"], ["color", "red", "rgb(0, 0, 0)"])).toBe("1px solid red");
    expect(await border("1px solid red", ["color", "blue", "rgb(0, 128, 0)"])).toBe("mismatch");
  });

  it("changes a gradient, and keeps the color under one that is added", async () => {
    const to = "linear-gradient(90deg, var(--color-ink) 0%, #fff 100%)";
    const picture = async (css: string, from: string, value = to) => {
      const root = await project({ "src/Card.css": `.card-title { ${css} }\n` });
      const did = await reason(editStyleRule(root, { src: TITLE, changes: [{ prop: "background-image", value, from }] }, TOKENS));
      return did === "written" ? /{([^}]*)}/.exec(await readFile(join(root, "src/Card.css"), "utf8"))![1]!.trim() : did;
    };
    expect(await picture("background: #fff;", "none")).toBe(`background: #fff; background-image: ${to};`);
    const was = "linear-gradient(rgb(14, 15, 18) 0%, rgb(255, 255, 255) 100%)";
    for (const name of ["background", "background-image"])
      expect(await picture(`${name}: linear-gradient(180deg,var(--color-ink) 0%, white 100%);`, was)).toBe(`${name}: ${to};`);
    expect(await picture("background: linear-gradient(red, blue);", was)).toBe("mismatch");
    expect(await picture("background: url(a.png) no-repeat;", 'url("http://x/a.png")')).toBe("mismatch");
  });

  it("knows a size by what the page's CSS says, where the browser only has px", async () => {
    const change = { prop: "width", value: "320px", from: "640px" };
    const css = { "src/Card.css": ".card-title { width: 50%; }\n" };
    expect(await reason(editStyleRule(await project(css), { src: TITLE, changes: [change] }, TOKENS))).toBe("mismatch");
    expect(await reason(editStyleRule(await project(css), { src: TITLE, changes: [{ ...change, authored: "100%" }] }, TOKENS))).toBe("mismatch");
    const root = await project(css);
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [{ ...change, authored: "50%" }] }, TOKENS))).toBe("written");
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toBe(".card-title { width: 320px; }\n");
  });

  it("adds a whole border where none is drawn, and a colour alone unless another rule sets it", async () => {
    const root = await project();
    const colour = { prop: "border-color", value: "red", from: "rgb(0, 0, 0)" };
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [colour] }, TOKENS))).toBe("written");
    const other = await project({ "src/Card.css": `${CARD_CSS}.card h2 { border-color: blue; }\n` });
    expect(await reason(editStyleRule(other, { src: TITLE, changes: [colour] }, TOKENS))).toBe("no-rule");
    const changes = [{ prop: "border-width", value: "1px", from: "0px" }, { prop: "border-style", value: "solid", from: "none" }, colour];
    const plain = await project();
    expect(await reason(editStyleRule(plain, { src: TITLE, changes }, TOKENS))).toBe("written");
    expect(await readFile(join(plain, "src/Card.css"), "utf8")).toContain("  border-width: 1px;\n  border-style: solid;\n  border-color: red;\n}");
  });

  it("refuses when the page doesn't render what the rule sets (something else styles it)", async () => {
    const root = await project();
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [{ prop: "padding", value: "var(--space-3)", from: "16px" }] }, TOKENS))).toBe("mismatch");
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toBe(CARD_CSS);
  });

  it("refuses a class other elements use too", async () => {
    const root = await project({ "src/Other.tsx": `export const Other = () => <h3 className="card-title big">Other</h3>;\n` });
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [{ prop: "padding", value: "var(--space-3)", from: "8px" }] }, TOKENS))).toBe("shared");
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toBe(CARD_CSS);
  });

  it("a copy in one of Inspa's own drafts is not another element of the app", async () => {
    const root = await project();
    await mkdir(join(root, "inspa/drafts/home"), { recursive: true });
    await writeFile(join(root, "inspa/drafts/home/A.tsx"), `export const Draft = () => <h3 className="card-title">Draft</h3>;\n`);
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [{ prop: "padding", value: "var(--space-3)", from: "8px" }] }, TOKENS))).toBe("written");
  });

  it("reads a variable the page's own class declares, unless two rules disagree on it", async () => {
    const change = { src: TITLE, changes: [{ prop: "color", value: "red", from: "rgb(102, 102, 102)" }] };
    const css = `.page { --ink-2: #666; }\n@media (prefers-color-scheme: dark) { .page { --ink-2: #999; } }\n.card-title { color: var(--ink-2); }\n`;
    expect(await reason(editStyleRule(await project({ "src/Card.css": css }), change, TOKENS))).toBe("written");
    expect(await reason(editStyleRule(await project({ "src/Card.css": `${css}.other { --ink-2: blue; }\n` }), change, TOKENS))).toBe("mismatch");
  });

  it("a longer class name, a selector in a test, or a word outside a string is not another use", async () => {
    const root = await project({
      "src/Other.tsx": `// card-title is styled in Card.css\nexport const Other = () => <h3 className="card-title-large">Other</h3>;\n`,
      "src/Card.test.tsx": `expect(document.querySelector("h2.card-title")).toBeTruthy();\n`,
    });
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [{ prop: "padding", value: "var(--space-3)", from: "8px" }] }, TOKENS))).toBe("written");
  });

  it("refuses when no rule, several rules, or a nested rule could be the one", async () => {
    const change = { prop: "padding", value: "var(--space-3)", from: "8px" };
    expect(
      await reason(editStyleRule(await project({ "src/Card.css": ".card .card-title { padding: 8px; }\n" }), { src: TITLE, changes: [change] }, TOKENS)),
    ).toBe("no-rule");
    expect(await reason(editStyleRule(await project({ "src/Extra.css": ".card-title { padding: 8px; }\n" }), { src: TITLE, changes: [change] }, TOKENS))).toBe(
      "ambiguous",
    );
    expect(
      await reason(
        editStyleRule(
          await project({ "src/Card.css": ".card-title { padding: 8px; &:hover { padding: 12px; } }\n" }),
          { src: TITLE, changes: [change] },
          TOKENS,
        ),
      ),
    ).toBe("ambiguous");
    expect(
      await reason(
        editStyleRule(await project({ "src/Card.css": ".card-title { padding: 8px; padding-left: 4px; }\n" }), { src: TITLE, changes: [change] }, TOKENS),
      ),
    ).toBe("mismatch");
    expect(
      await reason(
        editStyleRule(await project({ "src/Card.css": ".card-title { padding: 4px; padding: 8px; }\n" }), { src: TITLE, changes: [change] }, TOKENS),
      ),
    ).toBe("ambiguous");
    // The element's class is also in a selector list: what that sets stays, the rest goes in the class's own rule.
    const lists = await project({ "src/Card.css": ".card-title { padding: 8px; }\n.card-title, .card-sub { margin: 0; }\n" });
    expect(await reason(editStyleRule(lists, { src: TITLE, changes: [{ prop: "font-size", value: "var(--x)", from: "14px" }] }, TOKENS))).toBe("written");
    expect(await reason(editStyleRule(lists, { src: TITLE, changes: [{ prop: "margin", value: "4px", from: "0px" }] }, TOKENS))).toBe("no-rule");
  });

  it("of an element's several classes, takes the one only it has", async () => {
    const root = await project({
      "src/Card.tsx": CARD_TSX.replace('"card-title"', '"heading card-title"'),
      "src/Other.tsx": `export const Other = () => <h3 className="heading">Other</h3>;\n`,
      "src/Card.css": ".card-title { color: red; }\n.heading { padding: 8px; }\n",
    });
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [{ prop: "margin", value: "4px", from: "21px 0px" }] }, TOKENS))).toBe("written");
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toBe(".card-title { color: red; margin: 4px; }\n.heading { padding: 8px; }\n");
  });

  it("refuses a className it can't read, a module stylesheet, and an unchanged value", async () => {
    const root = await project();
    const change = { prop: "padding", value: "var(--space-3)", from: "8px" };
    expect(await reason(editStyleRule(root, { src: "src/Card.tsx:8:7", changes: [change] }, TOKENS))).toBe("no-class");
    // Its own inline style holds the padding, and wins over the rule.
    expect((await editStyleRule(root, { src: "src/Card.tsx:9:7", changes: [change] }, TOKENS)).files).toEqual(["src/Card.tsx"]);
    expect(await reason(editStyleRule(root, { src: "src/Missing.tsx:1:1", changes: [change] }, TOKENS))).toBe("not-found");
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [{ prop: "padding", value: "var(--space-2)", from: "8px" }] }, TOKENS))).toBe("unchanged");
    const modules = await project({ "src/Card.css": "", "src/Card.module.css": ".card-title { padding: 8px; }\n" });
    expect(await reason(editStyleRule(modules, { src: TITLE, changes: [change] }, TOKENS))).toBe("no-rule");
  });

  it("a cn() class with a one-line rule: the value is replaced in place", async () => {
    const root = await project();
    await editStyleRule(root, { src: BODY, changes: [{ prop: "margin", value: "var(--space-3)", from: "8px" }] }, TOKENS);
    expect(await readFile(join(root, "src/Card.css"), "utf8")).toContain(".card-body { margin: var(--space-3); }");
  });
});

describe("editStyleRule: a first size on a Hug element (resize handles, Fixed size; #867)", () => {
  const HEADER_TSX = `import "./Header.css";

export const Header = () => (
  <header className="page-header">
    <div className="page-header__actions">
      <button className="btn">New invoice</button>
    </div>
  </header>
);
`;
  const HEADER_CSS = `.page-header {
  display: flex;
  justify-content: space-between;
}

.page-header__actions {
  display: flex;
  gap: var(--space-2);
}
`;
  const ACTIONS = "src/Header.tsx:5:5";
  const header = (css = "") => project({ "src/Header.tsx": HEADER_TSX, "src/Header.css": HEADER_CSS + css });
  const width = (value: string, from = "116px") => ({ src: ACTIONS, changes: [{ prop: "width", value, from }] });

  it("adds width to the element's own rule when no rule sets it (Hug → Fixed), and writes fit-content back", async () => {
    const root = await header();
    const res = await editStyleRule(root, width("156px"), TOKENS);
    expect(res.changes).toEqual([{ prop: "width", file: "src/Header.css", selector: ".page-header__actions", before: null, after: "156px" }]);
    expect(await readFile(join(root, "src/Header.css"), "utf8")).toBe(
      HEADER_CSS.replace("gap: var(--space-2);\n}", "gap: var(--space-2);\n  width: 156px;\n}"),
    );
    // Back to Hug: the declaration it added now matches the page, and is changed in place.
    await editStyleRule(root, width("fit-content", "156px"), TOKENS);
    expect(await readFile(join(root, "src/Header.css"), "utf8")).toContain("  gap: var(--space-2);\n  width: fit-content;\n}");
  });

  it("adds height, min-* and max-* the same way", async () => {
    const root = await header();
    const changes = [
      { prop: "height", value: "40px", from: "36px" },
      { prop: "min-width", value: "120px", from: "0px" },
      { prop: "max-height", value: "80px", from: "none" },
    ];
    await editStyleRule(root, { src: ACTIONS, changes }, TOKENS);
    expect(await readFile(join(root, "src/Header.css"), "utf8")).toContain("  height: 40px;\n  min-width: 120px;\n  max-height: 80px;\n}");
  });

  it("refuses no-rule when another rule sets the element's width, and writes nothing", async () => {
    for (const css of [
      "\n.page-header .page-header__actions { width: 116px; }\n",
      "\n.page-header > .page-header__actions { width: 116px; }\n",
      "\n.page-header__actions.is-wide { width: 116px; }\n",
      "\n@media (max-width: 600px) {\n  .page-header .page-header__actions { width: 100%; }\n}\n",
    ]) {
      const root = await header(css);
      await expect(editStyleRule(root, width("156px"), TOKENS)).rejects.toMatchObject({ reason: "no-rule" });
      expect(await readFile(join(root, "src/Header.css"), "utf8")).toBe(HEADER_CSS + css);
    }
  });

  it("a descendant's, a pseudo-element's, a longer class's or another property's rule is not another setter", async () => {
    const css =
      "\n.page-header__actions .btn { width: 80px; }\n.page-header__actions::after { width: 4px; }\n" +
      ".page-header__actions-extra { width: 10px; }\n.page-header .page-header__actions { height: 32px; }\n" +
      "@media (max-width: 600px) {\n  .page-header__actions { width: 100%; }\n}\n";
    const root = await header(css);
    expect(await reason(editStyleRule(root, width("156px"), TOKENS))).toBe("written");
    expect(await readFile(join(root, "src/Header.css"), "utf8")).toContain("  gap: var(--space-2);\n  width: 156px;\n}");
  });
});

describe("editStyleRule at the scope chip's size and theme (IN-3, #703)", () => {
  const pad = { prop: "padding", value: "var(--space-3)", from: "8px 16px" };
  const red = { prop: "color", value: "var(--color-danger)", from: "rgb(14, 15, 18)" };
  const css = (root: string) => readFile(join(root, "src/Card.css"), "utf8");

  it("a media condition goes into a new @media block right after the element's rule", async () => {
    const root = await project();
    const res = await editStyleRule(root, { src: CARD, changes: [pad], media: "(min-width: 768px)" }, TOKENS);
    expect(res.changes).toEqual([
      { prop: "padding", file: "src/Card.css", selector: ".card", media: "(min-width: 768px)", before: null, after: "var(--space-3)" },
    ]);
    expect(await css(root)).toBe(
      CARD_CSS.replace(
        "  background: #ffffff;\n}\n",
        "  background: #ffffff;\n}\n\n@media (min-width: 768px) {\n  .card {\n    padding: var(--space-3);\n  }\n}\n",
      ),
    );
    expect(styleRuleEditSummary(res)).toBe("@media (min-width: 768px) .card padding: var(--space-3) (Card.css)");
  });

  it("an existing rule for the class in that @media is changed in place, checked against the page at that size", async () => {
    const md = "\n@media (min-width:768px) and (max-width: 1023px) {\n  .card { padding: var(--space-4); }\n}\n";
    const root = await project({ "src/Card.css": CARD_CSS + md });
    const media = "(min-width: 768px) and (max-width: 1023px)";
    // The page at this size shows the @media rule's value, not the element's own rule's.
    expect(await reason(editStyleRule(root, { src: CARD, changes: [pad], media }, TOKENS))).toBe("mismatch");
    const res = await editStyleRule(root, { src: CARD, changes: [{ ...pad, from: "16px" }], media }, TOKENS);
    expect(res.changes[0]).toMatchObject({ selector: ".card", media: "(min-width:768px) and (max-width: 1023px)", before: "var(--space-4)" });
    expect(await css(root)).toBe(CARD_CSS + md.replace("padding: var(--space-4)", "padding: var(--space-3)"));
  });

  it("a later block of the same @media without the class gets the rule at its end", async () => {
    const md = "\n@media (min-width: 768px) {\n  .card-foot { margin: 0; }\n}\n";
    const root = await project({ "src/Card.css": CARD_CSS + md });
    await editStyleRule(
      root,
      { src: CARD, changes: [pad, { prop: "border-radius", value: "var(--space-2)", from: "8px" }], media: "(min-width: 768px)" },
      TOKENS,
    );
    expect(await css(root)).toBe(
      CARD_CSS +
        "\n@media (min-width: 768px) {\n  .card-foot { margin: 0; }\n  .card {\n    padding: var(--space-3);\n    border-radius: var(--space-2);\n  }\n}\n",
    );
  });

  it("a size keeps its own value: a wider one stays below the new block, and one that never shows at the same time doesn't matter", async () => {
    const lg = "\n@media (min-width: 1024px) {\n  .card { padding: var(--space-4); }\n}\n";
    const root = await project({ "src/Card.css": CARD_CSS + lg });
    expect(await reason(editStyleRule(root, { src: CARD, changes: [pad], media: "(min-width: 768px)" }, TOKENS))).toBe("written");
    const out = await css(root);
    expect(out.indexOf("(min-width: 768px)")).toBeGreaterThan(out.indexOf("background: #ffffff"));
    expect(out.indexOf("(min-width: 768px)")).toBeLessThan(out.indexOf("(min-width: 1024px)"));
    expect(out.endsWith(lg)).toBe(true);
    // A phone's own value, next to a desktop rule.
    const phone = await project({ "src/Card.css": CARD_CSS + lg });
    expect(await reason(editStyleRule(phone, { src: CARD, changes: [pad], media: "(max-width: 639px)" }, TOKENS))).toBe("written");
    // The other way round the 640 rule would win over the new block at 768 and up, so nothing is written.
    const sm = await project({ "src/Card.css": CARD_CSS + lg.replace("1024px", "640px") });
    expect(await reason(editStyleRule(sm, { src: CARD, changes: [pad], media: "(min-width: 768px)" }, TOKENS))).toBe("ambiguous");
    expect(await css(sm)).toBe(CARD_CSS + lg.replace("1024px", "640px"));
  });

  it("refuses when another size's rule sets the property, a media rule comes first, or size and dark come together", async () => {
    const root = await project();
    // .card-title's padding is also set under @media (max-width: 600px).
    expect(
      await reason(
        editStyleRule(root, { src: TITLE, changes: [{ prop: "padding", value: "var(--space-3)", from: "8px" }], media: "(min-width: 480px)" }, TOKENS),
      ),
    ).toBe("ambiguous");
    expect(await reason(editStyleRule(root, { src: CARD, changes: [pad], media: "(min-width: 768px)", themes: ["dark"] }, TOKENS))).toBe("ambiguous");
    const early = await project({ "src/Card.css": "@media (min-width: 768px) {\n  .card { margin: 0; }\n}\n" + CARD_CSS });
    expect(await reason(editStyleRule(early, { src: CARD, changes: [pad], media: "(min-width: 768px)" }, TOKENS))).toBe("ambiguous");
    expect(await css(root)).toBe(CARD_CSS);
  });

  it("refuses a media condition that isn't one", async () => {
    const root = await project();
    expect(await reason(editStyleRule(root, { src: CARD, changes: [pad], media: "(min-width: 1px) { } body {" }, TOKENS))).toBe("invalid");
    expect(() => parseStyleRuleEdit({ src: CARD, changes: [pad], media: "screen; @import url(x)" })).toThrow(/media/);
    expect(() => parseStyleRuleEdit({ src: CARD, changes: [pad], themes: ["sepia"] })).toThrow(/themes/);
    expect(parseStyleRuleEdit({ src: CARD, changes: [pad], media: "(min-width: 768px)", themes: ["dark"] })).toMatchObject({
      media: "(min-width: 768px)",
      themes: ["dark"],
    });
  });

  it("dark only: a new `.dark .class` rule when the project themes with a .dark class, checked with the tokens' dark values", async () => {
    const root = await project({ "src/tokens.css": ":root { --color-ink: #0e0f12; }\n.dark { --color-ink: #f4f4f5; }\n" });
    // On a dark frame `.card-title { color: var(--color-ink) }` computes to the token's dark value.
    const themed = TOKENS.map((t) => (t.name === "--color-ink" ? { ...t, themes: { dark: "#f4f4f5" } } : t));
    const onDark = { ...red, from: "rgb(244, 244, 245)" };
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [onDark], themes: ["dark"] }, TOKENS))).toBe("mismatch");
    // Light only still checks with the light values.
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [onDark], themes: ["light"] }, themed))).toBe("mismatch");
    const res = await editStyleRule(root, { src: TITLE, changes: [onDark], themes: ["dark"] }, themed);
    expect(res.changes[0]).toMatchObject({ selector: ".dark .card-title", before: null, after: "var(--color-danger)" });
    expect(await css(root)).toBe(
      CARD_CSS.replace(
        "  font-weight: var(--font-weight-medium);\n}\n",
        "  font-weight: var(--font-weight-medium);\n}\n\n.dark .card-title {\n  color: var(--color-danger);\n}\n",
      ),
    );
  });

  it('dark only: an existing [data-theme="dark"] rule is changed in place', async () => {
    const dark = '\n[data-theme="dark"] .card-title {\n  color: #f4f4f5;\n}\n';
    const root = await project({ "src/Card.css": CARD_CSS + dark });
    expect(await reason(editStyleRule(root, { src: TITLE, changes: [red], themes: ["dark"] }, TOKENS))).toBe("mismatch");
    const res = await editStyleRule(root, { src: TITLE, changes: [{ ...red, from: "rgb(244, 244, 245)" }], themes: ["dark"] }, TOKENS);
    expect(res.changes[0]).toMatchObject({ selector: '[data-theme="dark"] .card-title', before: "#f4f4f5" });
    expect(await css(root)).toBe(CARD_CSS + dark.replace("#f4f4f5", "var(--color-danger)"));
  });

  it("dark only: a prefers-color-scheme project gets a new @media block after the rule", async () => {
    const root = await project({
      "src/tokens.css": ":root { --color-ink: #0e0f12; }\n@media (prefers-color-scheme: dark) {\n  :root { --color-ink: #f4f4f5; }\n}\n",
    });
    const res = await editStyleRule(root, { src: TITLE, changes: [red], themes: ["dark"] }, TOKENS);
    expect(res.changes[0]).toMatchObject({ selector: ".card-title", media: "(prefers-color-scheme: dark)" });
    expect(await css(root)).toContain(
      "  font-weight: var(--font-weight-medium);\n}\n\n@media (prefers-color-scheme: dark) {\n  .card-title {\n    color: var(--color-danger);\n  }\n}\n\n.card-body",
    );
  });

  it("dark only: refuses with a reason when the project has no dark rule, or several kinds", async () => {
    expect(await reason(editStyleRule(await project(), { src: TITLE, changes: [red], themes: ["dark"] }, TOKENS))).toBe("no-dark");
    const both = await project({
      "src/tokens.css": ".dark { --color-ink: #fff; }\n@media (prefers-color-scheme: dark) {\n  :root { --color-ink: #fff; }\n}\n",
    });
    expect(await reason(editStyleRule(both, { src: TITLE, changes: [red], themes: ["dark"] }, TOKENS))).toBe("ambiguous");
  });

  it("both themes: the element's rule and a dark rule that sets the property take the value; light alone is the plain write", async () => {
    const dark = "\n.dark .card-title {\n  color: #f4f4f5;\n}\n";
    const root = await project({ "src/Card.css": CARD_CSS + dark });
    // The frame may show either theme: its `from` is checked against both.
    const themed = TOKENS.map((t) => (t.name === "--color-ink" ? { ...t, themes: { dark: "#f4f4f5" } } : t));
    expect(
      await reason(
        editStyleRule(
          await project({ "src/Card.css": CARD_CSS + dark }),
          { src: TITLE, changes: [{ ...red, from: "rgb(244, 244, 245)" }], themes: ["light", "dark"] },
          themed,
        ),
      ),
    ).toBe("written");
    const res = await editStyleRule(root, { src: TITLE, changes: [red], themes: ["light", "dark"] }, TOKENS);
    expect(res.changes.map((c) => [c.selector, c.before])).toEqual([
      [".card-title", "var(--color-ink)"],
      [".dark .card-title", "#f4f4f5"],
    ]);
    expect(await css(root)).toBe(
      (CARD_CSS + dark).replace("  color: var(--color-ink);", "  color: var(--color-danger);").replace("#f4f4f5", "var(--color-danger)"),
    );

    const light = await project({ "src/Card.css": CARD_CSS + dark });
    const one = await editStyleRule(light, { src: TITLE, changes: [red], themes: ["light"] }, TOKENS);
    expect(one.changes.map((c) => c.selector)).toEqual([".card-title"]);
    expect(await css(light)).toBe((CARD_CSS + dark).replace("  color: var(--color-ink);", "  color: var(--color-danger);"));
  });
});
