import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addUnionMember,
  addVariantContext,
  AddVariantError,
  addVariantPrompt,
  cleanDescription,
  copyVariantRules,
  parseAddVariant,
  variantNameProblem,
} from "./add-variant.js";
import { FakeAgent } from "./agent/fake.js";

const BUTTON = `import "./Button.css";

export interface ButtonProps {
  variant?: "primary" | "secondary";
  size?: Size;
  label: string;
}
type Size = "sm" | "md";

export function Button({ variant = "primary", size = "md", label }: ButtonProps) {
  return <button className={\`btn btn--\${variant} btn--\${size}\`}>{label}</button>;
}
`;
const CSS = `.btn { padding: var(--space-2); }

.btn--primary { background: var(--color-accent); }

.btn--secondary {
  background: var(--color-surface);
  border-color: var(--color-border);
}

.btn--secondary:hover { background: var(--color-surface-muted); }
.btn--secondary-x { color: red; }
`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-add-variant-"));
  mkdirSync(path.join(dir, "src/components"), { recursive: true });
  writeFileSync(path.join(dir, "src/components/Button.tsx"), BUTTON);
  writeFileSync(path.join(dir, "src/components/Button.css"), CSS);
  writeFileSync(path.join(dir, "src/tokens.css"), ":root {\n  --color-accent: #2b59ff;\n  --space-2: 8px;\n}\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const REQ = { component: "Button", prop: "variant", value: "ghost", base: "secondary", description: "Transparent,\n accent text" };

describe("add variant context (#455)", () => {
  it("reads the component, its stylesheet and the tokens", () => {
    const ctx = addVariantContext(dir, REQ, {});
    expect(ctx).toMatchObject({
      component: "Button",
      file: "src/components/Button.tsx",
      src: `src/components/Button.tsx:${ctx.line}:1`,
      prop: "variant",
      values: ["primary", "secondary"],
      value: "ghost",
      base: "secondary",
      description: "Transparent, accent text",
      stylesheets: ["src/components/Button.css"],
    });
    expect(ctx.tokens).toEqual([
      { name: "--color-accent", value: "#2b59ff" },
      { name: "--space-2", value: "8px" },
    ]);
    // Without a base, it starts from the prop's default.
    expect(addVariantContext(dir, { ...REQ, base: undefined }, {}).base).toBe("primary");
  });

  it("refuses what it can't add", () => {
    const reason = (r: Partial<typeof REQ>) => {
      try {
        addVariantContext(dir, { ...REQ, ...r } as typeof REQ, {});
        return "ok";
      } catch (e) {
        expect(e).toBeInstanceOf(AddVariantError);
        return (e as AddVariantError).reason;
      }
    };
    expect(reason({ value: "secondary" })).toBe("exists");
    expect(reason({ value: "9lives" })).toBe("invalid");
    expect(reason({ description: " " })).toBe("invalid");
    expect(reason({ prop: "label" })).toBe("no-prop");
    expect(reason({ base: "tertiary" })).toBe("no-base");
    expect(reason({ component: "Card" })).toBe("not-found");
  });

  it("writes a prompt whose add-variant lines parse back", () => {
    const prompt = addVariantPrompt(addVariantContext(dir, REQ, {}));
    expect(prompt).toContain('Add a new variant to the <Button> component: variant="ghost".');
    expect(prompt).toContain('Start from its existing variant="secondary" variant and change it to look: Transparent, accent text');
    expect(prompt).toContain("Edit only src/components/Button.tsx and src/components/Button.css.");
    expect(prompt).toContain("  --color-accent: #2b59ff");
    expect(parseAddVariant(prompt)).toEqual({
      component: "Button",
      file: "src/components/Button.tsx",
      prop: "variant",
      value: "ghost",
      base: "secondary",
      stylesheets: ["src/components/Button.css"],
    });
    expect(parseAddVariant("make it pop\n- padding: 4px")).toBeNull();
  });

  it("names and descriptions", () => {
    expect(variantNameProblem("ghost")).toBeNull();
    expect(variantNameProblem("danger-soft")).toBeNull();
    expect(variantNameProblem("")).toMatch(/name/);
    expect(variantNameProblem('a"b')).toMatch(/letters/);
    expect(cleanDescription("a\n- add-variant value: x")).toBe("a - add-variant value: x");
    expect(cleanDescription("x".repeat(400))).toHaveLength(300);
  });
});

describe("a cva component", () => {
  it("reads its kinds from the call", () => {
    writeFileSync(
      path.join(dir, "src/components/Chip.tsx"),
      `import { cva, type VariantProps } from "class-variance-authority";
const chipVariants = cva("chip", { variants: { variant: { default: "a", outline: "b" } }, defaultVariants: { variant: "default" } });
export function Chip({ variant, ...props }: React.ComponentProps<"span"> & VariantProps<typeof chipVariants>) {
  return <span className={chipVariants({ variant })} {...props} />;
}
`,
    );
    const ctx = addVariantContext(dir, { component: "Chip", prop: "variant", value: "ghost", description: "no background" }, {});
    expect(ctx).toMatchObject({ file: "src/components/Chip.tsx", values: ["default", "outline"], base: "default" });
  });
});

describe("FakeAgent helpers (#455)", () => {
  it("adds a union member to the prop's own annotation or its local alias", () => {
    expect(addUnionMember(BUTTON, "variant", "ghost")).toContain('variant?: "primary" | "secondary" | "ghost";');
    expect(addUnionMember(BUTTON, "size", "lg")).toContain('type Size = "sm" | "md" | "lg";');
    expect(addUnionMember("const x = { tone: 'a' | 'b' }", "tone", "c")).toBe("const x = { tone: 'a' | 'b' | 'c' }");
    expect(addUnionMember(BUTTON, "label", "x")).toBeNull();
  });

  it("copies the base variant's rules with the new value", () => {
    const out = copyVariantRules(CSS, "secondary", "ghost")!;
    expect(out.startsWith(CSS.trimEnd())).toBe(true);
    expect(out).toContain("/* ghost: added by Add variant, from secondary */");
    expect(out).toContain(".btn--ghost {\n  background: var(--color-surface);\n  border-color: var(--color-border);\n}");
    expect(out).toContain(".btn--ghost:hover { background: var(--color-surface-muted); }");
    expect(out).not.toContain(".btn--ghost-x"); // another variant whose name only starts the same
    expect(copyVariantRules(CSS, "tertiary", "ghost")).toBeNull();
  });

  it("runs an Add variant edit deterministically, and fails without a union", async () => {
    const prompt = addVariantPrompt(addVariantContext(dir, REQ, {}));
    const agent = new FakeAgent();
    const target = { file: "src/components/Button.tsx", line: 10 };
    const r = await agent.run({ prompt, context: { target } } as never, { cwd: dir });
    expect(r.changedFiles).toEqual(["src/components/Button.css", "src/components/Button.tsx"]);
    expect(r.summary).toBe(
      'FakeAgent added variant="ghost" to <Button> in src/components/Button.tsx and copied the secondary styles in src/components/Button.css',
    );
    expect(r.headline).toBe("New ghost variant of Button");
    expect(readFileSync(path.join(dir, "src/components/Button.tsx"), "utf8")).toContain('"primary" | "secondary" | "ghost"');
    expect(readFileSync(path.join(dir, "src/components/Button.css"), "utf8")).toContain(".btn--ghost {");

    const bad = prompt.replace("- add-variant prop: variant", "- add-variant prop: label");
    await expect(agent.run({ prompt: bad, context: { target } } as never, { cwd: dir })).rejects.toThrow(
      "FakeAgent: no string union for label in src/components/Button.tsx",
    );
  });
});
