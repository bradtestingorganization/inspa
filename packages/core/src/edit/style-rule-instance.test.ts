/**
 * #995: a style edit on a component instance whose element builds its className at run time (ledgerly's
 * `Button`) is written for that instance only, at its call site (`usage`), never on the shared `.btn` rule.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { editStyleRule, parseStyleRuleEdit, StyleRuleError } from "../index.js";

const TOKENS = [
  { name: "--space-2", value: "8px" },
  { name: "--space-4", value: "16px" },
];

/** examples/ledgerly/src/components/Button.tsx, as shipped. */
const BUTTON_TSX = `import type { ButtonHTMLAttributes } from "react";
import "./Button.css";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary";
}

export function Button({ variant = "primary", className, type = "button", ...rest }: ButtonProps) {
  const classes = ["btn", \`btn--\${variant}\`, className].filter(Boolean).join(" ");
  return <button type={type} className={classes} {...rest} />;
}
`;
const BUTTON = "src/components/Button.tsx:10:10";

const BUTTON_CSS = `.btn {
  display: inline-flex;
  padding: var(--space-2) var(--space-4);
  border-radius: 8px;
}

.btn--primary {
  background: #2448d8;
  color: #ffffff;
}

.btn--primary:hover {
  background: #1d3bb3;
}
`;

const PAGE_TSX = `import { Button } from "../components/Button.js";

export function Page() {
  return (
    <header>
      <Button variant="secondary">Export</Button>
      <Button>New invoice</Button>
      <Button className="page-cta">Get started</Button>
      <Button className={cta}>Dynamic</Button>
      <Button {...more}>Spread</Button>
    </header>
  );
}
`;
const NEW_INVOICE = "src/pages/Page.tsx:7:7";
const CTA = "src/pages/Page.tsx:8:7";
const DYNAMIC = "src/pages/Page.tsx:9:7";
const SPREAD = "src/pages/Page.tsx:10:7";

const PAGE_CSS = `.page-cta {
  width: 120px;
}
`;

let dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  dirs = [];
});

async function project(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "inspa-style-instance-"));
  dirs.push(root);
  await mkdir(join(root, "src/components"), { recursive: true });
  await mkdir(join(root, "src/pages"), { recursive: true });
  const all = {
    "src/components/Button.tsx": BUTTON_TSX,
    "src/components/Button.css": BUTTON_CSS,
    "src/pages/Page.tsx": PAGE_TSX,
    "src/pages/Page.css": PAGE_CSS,
    ...files,
  };
  for (const [name, text] of Object.entries(all)) await writeFile(join(root, name), text);
  return root;
}

async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(StyleRuleError);
    return (e as StyleRuleError).reason;
  }
  return "written";
}

const width = (value: string, from: string) => [{ prop: "width", value, from }];

describe("style edit on a component instance (#995)", () => {
  it("sizes one Button: a class on its call site and a rule of its own, .btn untouched", async () => {
    const root = await project();
    const result = await editStyleRule(root, { src: BUTTON, usage: NEW_INVOICE, changes: width("156px", "116px") }, TOKENS);
    expect(result.files).toEqual(["src/pages/Page.tsx", "src/components/Button.css"]);
    expect(result.changes).toEqual([{ prop: "width", file: "src/components/Button.css", selector: ".button-new-invoice", before: null, after: "156px" }]);
    const page = await readFile(join(root, "src/pages/Page.tsx"), "utf8");
    expect(page).toBe(PAGE_TSX.replace("<Button>New invoice", '<Button className="button-new-invoice">New invoice'));
    const css = await readFile(join(root, "src/components/Button.css"), "utf8");
    expect(css).toBe(`${BUTTON_CSS}\n.button-new-invoice {\n  width: 156px;\n}\n`);
    expect(await readFile(join(root, "src/components/Button.tsx"), "utf8")).toBe(BUTTON_TSX);
    expect(result.diffs.map((d) => d.file)).toEqual(result.files);

    // The second drag finds the class the first one wrote, and changes its rule in place.
    const again = await editStyleRule(root, { src: BUTTON, usage: NEW_INVOICE, changes: width("180px", "156px") }, TOKENS);
    expect(again.changes).toEqual([{ prop: "width", file: "src/components/Button.css", selector: ".button-new-invoice", before: "156px", after: "180px" }]);
    expect(await readFile(join(root, "src/components/Button.css"), "utf8")).toBe(`${BUTTON_CSS}\n.button-new-invoice {\n  width: 180px;\n}\n`);
    expect(await readFile(join(root, "src/pages/Page.tsx"), "utf8")).toBe(page);
  });

  it("writes the new rule into the stylesheet the call site imports, under a name nothing uses yet", async () => {
    const root = await project({
      "src/pages/Page.tsx": `import "./Page.css";\n${PAGE_TSX}`,
      "src/pages/Page.css": `${PAGE_CSS}\n.button-new-invoice { color: red; }\n`,
    });
    const result = await editStyleRule(
      root,
      { src: BUTTON, usage: "src/pages/Page.tsx:8:7", changes: [{ prop: "height", value: "40px", from: "36px" }] },
      TOKENS,
    );
    expect(result.changes[0]).toMatchObject({ file: "src/pages/Page.css", selector: ".button-new-invoice-2" });
    expect(await readFile(join(root, "src/pages/Page.css"), "utf8")).toMatch(/\.button-new-invoice-2 \{\n {2}height: 40px;\n\}\n$/);
  });

  it("a call site with a plain className takes the change in that class's rule", async () => {
    const root = await project();
    const result = await editStyleRule(root, { src: BUTTON, usage: CTA, changes: width("140px", "120px") }, TOKENS);
    expect(result.changes).toEqual([{ prop: "width", file: "src/pages/Page.css", selector: ".page-cta", before: "120px", after: "140px" }]);
    expect(await readFile(join(root, "src/pages/Page.tsx"), "utf8")).toBe(PAGE_TSX);
  });

  it("refuses what it can't write for this instance alone, and writes nothing", async () => {
    const root = await project();
    // No call site: as before, the className isn't a plain string.
    expect(await reason(editStyleRule(root, { src: BUTTON, changes: width("156px", "116px") }, TOKENS))).toBe("no-class");
    // .btn sets padding for every Button: a rule of the same weight would depend on stylesheet order.
    expect(
      await reason(editStyleRule(root, { src: BUTTON, usage: NEW_INVOICE, changes: [{ prop: "padding", value: "12px", from: "8px 16px" }] }, TOKENS)),
    ).toBe("no-rule");
    // .btn--primary (from the template `btn--${variant}`) sets the colour.
    expect(
      await reason(editStyleRule(root, { src: BUTTON, usage: NEW_INVOICE, changes: [{ prop: "color", value: "red", from: "rgb(255, 255, 255)" }] }, TOKENS)),
    ).toBe("no-rule");
    expect(await reason(editStyleRule(root, { src: BUTTON, usage: DYNAMIC, changes: width("156px", "116px") }, TOKENS))).toBe("no-class");
    expect(await reason(editStyleRule(root, { src: BUTTON, usage: SPREAD, changes: width("156px", "116px") }, TOKENS))).toBe("no-class");
    expect(await reason(editStyleRule(root, { src: BUTTON, usage: NEW_INVOICE, media: "(min-width: 768px)", changes: width("156px", "116px") }, TOKENS))).toBe(
      "ambiguous",
    );
    expect(await readFile(join(root, "src/pages/Page.tsx"), "utf8")).toBe(PAGE_TSX);
    expect(await readFile(join(root, "src/components/Button.css"), "utf8")).toBe(BUTTON_CSS);
  });

  it("refuses a component that doesn't forward className, or lets a later spread replace it", async () => {
    const own = BUTTON_TSX.replace(', className, type = "button"', ', type = "button"').replace(", className]", "]");
    const root = await project({ "src/components/Button.tsx": own });
    expect(await reason(editStyleRule(root, { src: BUTTON, usage: NEW_INVOICE, changes: width("156px", "116px") }, TOKENS))).toBe("no-class");

    const leaky = BUTTON_TSX.replace('{ variant = "primary", className, type = "button", ...rest }: ButtonProps', "props: ButtonProps").replace(
      'const classes = ["btn", `btn--${variant}`, className]',
      'const { variant = "primary", type = "button", ...rest } = props;\n  const classes = ["btn", `btn--${variant}`, props.className]',
    );
    const root2 = await project({ "src/components/Button.tsx": leaky });
    expect(await reason(editStyleRule(root2, { src: "src/components/Button.tsx:11:10", usage: NEW_INVOICE, changes: width("156px", "116px") }, TOKENS))).toBe(
      "no-class",
    );
    expect(await readFile(join(root2, "src/pages/Page.tsx"), "utf8")).toBe(PAGE_TSX);
  });

  it("Only here (`only`): a rule that wins over the component's, then every edit in that rule", async () => {
    const root = await project();
    const only = (prop: string, value: string, from: string) =>
      editStyleRule(root, { src: BUTTON, usage: NEW_INVOICE, only: true, changes: [{ prop, value, from }] }, TOKENS);
    expect((await only("background-color", "#111111", "rgb(36, 72, 216)")).changes[0]).toMatchObject({ selector: ".btn.button-new-invoice", before: null });
    await only("border-radius", "999px", "8px");
    await only("border-radius", "4px", "999px");
    expect(await readFile(join(root, "src/components/Button.css"), "utf8")).toBe(
      `${BUTTON_CSS}\n.btn.button-new-invoice {\n  background-color: #111111;\n  border-radius: 4px;\n}\n`,
    );
    // A component with one plain class can't be changed for one use: never the shared rule.
    const plain = BUTTON_TSX.replace("className={classes}", 'className="btn"');
    const root2 = await project({ "src/components/Button.tsx": plain });
    expect(await reason(editStyleRule(root2, { src: BUTTON, usage: NEW_INVOICE, only: true, changes: width("156px", "116px") }, TOKENS))).toBe("shared");
    expect(await readFile(join(root2, "src/components/Button.css"), "utf8")).toBe(BUTTON_CSS);
  });

  it("Only here in the dark theme: a dark rule for this one, then its light rule before it", async () => {
    const DARK = "\n@media (prefers-color-scheme: dark) {\n  :root {\n    color: #eee;\n  }\n}\n";
    const root = await project({
      "src/components/Button.css": BUTTON_CSS + DARK,
    });
    const only = (value: string, from: string, theme: "light" | "dark") =>
      editStyleRule(
        root,
        {
          src: BUTTON,
          usage: NEW_INVOICE,
          only: true,
          changes: [{ prop: "background-color", value, from }],
          themes: [theme],
        },
        TOKENS,
      );
    expect((await only("#111111", "rgb(36, 72, 216)", "dark")).changes[0]).toMatchObject({
      selector: ".btn.button-new-invoice",
      media: "(prefers-color-scheme: dark)",
    });
    await only("#222222", "rgb(17, 17, 17)", "dark");
    const page = await readFile(join(root, "src/pages/Page.tsx"), "utf8");
    expect(page).toBe(PAGE_TSX.replace("<Button>New", '<Button className="button-new-invoice">New'));
    await only("#333333", "rgb(36, 72, 216)", "light");
    await only("#444444", "rgb(51, 51, 51)", "light");
    expect(await readFile(join(root, "src/pages/Page.tsx"), "utf8")).toBe(page);
    expect(await readFile(join(root, "src/components/Button.css"), "utf8")).toBe(
      `${BUTTON_CSS}${DARK}\n.btn.button-new-invoice {\n  background-color: #444444;\n}\n\n@media (prefers-color-scheme: dark) {\n  .btn.button-new-invoice {\n    background-color: #222222;\n  }\n}\n`,
    );
  });

  it("parses `usage` from the API body", () => {
    expect(parseStyleRuleEdit({ src: BUTTON, usage: NEW_INVOICE, changes: width("156px", "116px") }).usage).toBe(NEW_INVOICE);
    expect(() => parseStyleRuleEdit({ src: BUTTON, usage: 3, changes: width("156px", "116px") })).toThrow(StyleRuleError);
  });
});
