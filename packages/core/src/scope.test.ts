/** #118: "this instance" vs "the component" — usage count and agent context. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildClaudePrompt, countUsages, parseSourceLocation, projectContext, scopeContext } from "./index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const demoRoot = path.resolve(here, "../../../examples/invoices");

let root: string;
const write = (rel: string, text: string) => {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
};

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-usages-"));
  write("src/components/Button.tsx", `export function Button() {\n  return <button />;\n}\n`);
  write("src/A.tsx", `const a = <Button>x</Button>;\nconst b = <Button\n  variant="x"\n/>;\nconst c = <Button/>;\nconst d = <ButtonGroup />;\n`);
  write("src/B.jsx", `export const B = () => <Button onClick={f}>y</Button>;\n`);
  write("src/A.test.tsx", `<Button />`);
  write("src/Button.stories.tsx", `<Button />`);
  write("node_modules/lib/x.tsx", `<Button />`);
  write("dist/x.js", `<Button />`);
  write("src/Ns.tsx", `<UI.Button /> <UI.Button>`);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("countUsages", () => {
  it("counts <Name uses in source files, not similar names, tests, stories or vendored code", () => {
    expect(countUsages(root, "Button")).toBe(4);
    expect(countUsages(root, "ButtonGroup")).toBe(1);
    expect(countUsages(root, "UI.Button")).toBe(2);
    expect(countUsages(root, "Missing")).toBe(0);
  });

  it("rejects things that aren't component names", () => {
    expect(() => countUsages(root, "button")).toThrow(/component name/);
    expect(() => countUsages(root, "B(.*)")).toThrow(/component name/);
    expect(() => countUsages(root, "")).toThrow(/component name/);
  });

  it("counts the demo's four <Button> uses", () => {
    expect(countUsages(demoRoot, "Button")).toBe(4);
  });
});

const DEF = "src/components/Button.tsx:10:10";
const USE = "src/billing/InvoicesPage.tsx:33:13";

describe("scopeContext", () => {
  it("is undefined without a scope", () => {
    expect(scopeContext({ src: DEF, component: "Button", usage: USE })).toBeUndefined();
  });

  it("instance: the call site is src, the definition comes along", () => {
    expect(scopeContext({ src: USE, component: "Button", scope: "instance", definition: DEF, uses: 4 })).toEqual({
      kind: "instance",
      component: "Button",
      instance: USE,
      definition: DEF,
      uses: 4,
    });
  });

  it("component: the definition is src, the usage comes along", () => {
    expect(scopeContext({ src: DEF, component: "Button", usage: USE, scope: "component", uses: 4 })).toEqual({
      kind: "component",
      component: "Button",
      instance: USE,
      definition: DEF,
      uses: 4,
    });
  });
});

describe("agent context says which one the designer chose", () => {
  it("projectContext targets the call site for 'instance' and carries the scope", () => {
    const selection = { src: USE, component: "Button", scope: "instance" as const, definition: DEF, uses: 4 };
    const target = { ...parseSourceLocation(USE), component: "Button" };
    const ctx = projectContext({ root: demoRoot, target, selection, prompt: "green" });
    expect(ctx.target).toMatchObject({ file: "src/billing/InvoicesPage.tsx", line: 33 });
    expect(ctx.surroundingSource).toContain("<Button>New invoice</Button>");
    expect(ctx.scope).toMatchObject({ kind: "instance", definition: DEF, uses: 4 });
  });

  it("the Claude prompt tells the agent not to edit the shared component for 'instance'", () => {
    const prompt = buildClaudePrompt({
      prompt: "make it green",
      context: { target: { file: "src/billing/InvoicesPage.tsx", line: 33, component: "Button" }, scope: scopeContext({ src: USE, component: "Button", scope: "instance", definition: DEF, uses: 4 }) },
    });
    expect(prompt).toContain("THIS INSTANCE only (src/billing/InvoicesPage.tsx:33:13)");
    expect(prompt).toContain("Do not edit the shared component (src/components/Button.tsx:10:10) (4 uses in the app)");
  });

});
