/**
 * New project: a React + Vite app, written into a folder of its own and committed, so the first design has something to
 * start from. It comes with its own parts and styles, with those of another project, or on a library. What it depends on
 * is installed by the install step when it opens.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { addLibrary } from "../library-add.js";

/** `"A habit tracker!"` → `"a-habit-tracker"`; at most 40 characters; never empty. */
export function projectSlug(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "new-project";
}

/** The look of a project that starts with its own parts. */
export const COLORS = { ink: "#18181b", indigo: "#4f46e5", blue: "#1d6fd8", green: "#15803d", teal: "#0f766e", orange: "#c2410c", pink: "#be185d" } as const; // allow-raw-hex: the colours a new project can be made in
export const CORNERS = { square: "2px", soft: "8px", round: "18px" } as const;
export const LETTERING = {
  plain: "ui-sans-serif, system-ui, sans-serif",
  bookish: "Georgia, serif",
  technical: "ui-monospace, Menlo, Consolas, monospace",
} as const;
export interface Look {
  color: keyof typeof COLORS;
  corners: keyof typeof CORNERS;
  lettering: keyof typeof LETTERING;
}
const DEFAULT_LOOK: Look = { color: "teal", corners: "soft", lettering: "plain" };

export function isLook(v: unknown): v is Look {
  const l = v as Look | null;
  return !!l && typeof l === "object" && Object.hasOwn(COLORS, l.color) && Object.hasOwn(CORNERS, l.corners) && Object.hasOwn(LETTERING, l.lettering);
}

/** A library's packages, and a first page on it. shadcn/ui's parts are copied in by its own command ({@link createProject}). */
interface Library {
  packages: Record<string, string>;
  vite?: { import: string; plugin: string };
  css?: string;
  /** `main.tsx` imports, and what goes round the app. */
  imports?: string;
  wrap?: [open: string, close: string];
  app: (title: string) => string;
}
const page = (imports: string, body: string) => `${imports}\n\nexport function Home() {\n  return (\n${body}\n  );\n}\n`;
const LIBRARIES: Record<string, Library> = {
  shadcn: {
    packages: { tailwindcss: "^4.3.5", "@tailwindcss/vite": "^4.3.5" },
    vite: { import: `import tailwindcss from "@tailwindcss/vite";`, plugin: "tailwindcss()" },
    css: `@import "tailwindcss";\n`,
    app: (t) =>
      page(
        `import { Button } from "../components/ui/button";\nimport { Input } from "../components/ui/input";`,
        `    <main className="mx-auto flex max-w-2xl flex-col items-start gap-4 p-12 font-sans text-foreground">\n      <h1 className="text-3xl font-semibold tracking-tight">${t}</h1>\n      <Input placeholder="Search" aria-label="Search" />\n      <Button>Get started</Button>\n    </main>`,
      ),
  },
  mui: {
    packages: { "@mui/material": "^9.6.0", "@emotion/react": "^11.14.0", "@emotion/styled": "^11.14.1" },
    imports: `import { CssBaseline } from "@mui/material";`,
    wrap: ["<CssBaseline />\n    ", ""],
    app: (t) =>
      page(
        `import { Button, Container, Stack, TextField, Typography } from "@mui/material";`,
        `    <Container maxWidth="sm" sx={{ py: 6 }}>\n      <Stack spacing={3}>\n        <Typography variant="h4" component="h1">\n          ${t}\n        </Typography>\n        <TextField label="Search" />\n        <Button variant="contained" sx={{ alignSelf: "flex-start" }}>\n          Get started\n        </Button>\n      </Stack>\n    </Container>`,
      ),
  },
  radix: {
    packages: { "@radix-ui/themes": "^3.3.0" },
    imports: `import { Theme } from "@radix-ui/themes";\nimport "@radix-ui/themes/styles.css";`,
    wrap: ["<Theme>\n      ", "\n    </Theme>"],
    app: (t) =>
      page(
        `import { Button, Container, Flex, Heading, TextField } from "@radix-ui/themes";`,
        `    <Container size="2" p="6">\n      <Flex direction="column" gap="4" align="start">\n        <Heading as="h1">${t}</Heading>\n        <TextField.Root placeholder="Search" aria-label="Search" />\n        <Button>Get started</Button>\n      </Flex>\n    </Container>`,
      ),
  },
  mantine: {
    packages: { "@mantine/core": "^9.9.1", "@mantine/hooks": "^9.9.1" },
    imports: `import { MantineProvider } from "@mantine/core";\nimport "@mantine/core/styles.css";`,
    wrap: ["<MantineProvider>\n      ", "\n    </MantineProvider>"],
    app: (t) =>
      page(
        `import { Button, Container, Stack, TextInput, Title } from "@mantine/core";`,
        `    <Container size="sm" py="xl">\n      <Stack align="flex-start">\n        <Title>${t}</Title>\n        <TextInput label="Search" />\n        <Button>Get started</Button>\n      </Stack>\n    </Container>`,
      ),
  },
  chakra: {
    packages: { "@chakra-ui/react": "^3.38.0", "@emotion/react": "^11.14.0" },
    imports: `import { ChakraProvider, defaultSystem } from "@chakra-ui/react";`,
    wrap: ["<ChakraProvider value={defaultSystem}>\n      ", "\n    </ChakraProvider>"],
    app: (t) =>
      page(
        `import { Button, Container, Heading, Input, Stack } from "@chakra-ui/react";`,
        `    <Container maxW="2xl" py="12">\n      <Stack gap="4" align="flex-start">\n        <Heading as="h1" size="3xl">\n          ${t}\n        </Heading>\n        <Input placeholder="Search" aria-label="Search" />\n        <Button>Get started</Button>\n      </Stack>\n    </Container>`,
      ),
  },
  heroui: {
    packages: { "@heroui/react": "^3.2.9", "@heroui/styles": "^3.2.9", tailwindcss: "^4.3.5", "@tailwindcss/vite": "^4.3.5" },
    vite: { import: `import tailwindcss from "@tailwindcss/vite";`, plugin: "tailwindcss()" },
    css: `@import "tailwindcss";\n@import "@heroui/styles";\n`,
    app: (t) =>
      page(
        `import { Button, Input } from "@heroui/react";`,
        `    <main className="mx-auto flex max-w-2xl flex-col items-start gap-4 p-12">\n      <h1 className="text-3xl font-semibold">${t}</h1>\n      <Input placeholder="Search" aria-label="Search" />\n      <Button>Get started</Button>\n    </main>`,
      ),
  },
  antd: {
    packages: { antd: "^6.7.4" },
    app: (t) =>
      page(
        `import { Button, Flex, Input, Typography } from "antd";`,
        `    <Flex vertical gap="middle" align="flex-start" style={{ maxWidth: 640, margin: "0 auto", padding: 48 }}>\n      <Typography.Title>${t}</Typography.Title>\n      <Input placeholder="Search" aria-label="Search" />\n      <Button type="primary">Get started</Button>\n    </Flex>`,
      ),
  },
  "react-aria": {
    packages: { "react-aria-components": "^1.23.0" },
    app: (t) =>
      page(
        `import { Button, Input, Label, TextField } from "react-aria-components";`,
        `    <main style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 16, maxWidth: 640, margin: "0 auto", padding: 48 }}>\n      <h1>${t}</h1>\n      <TextField>\n        <Label>Search</Label> <Input />\n      </TextField>\n      <Button>Get started</Button>\n    </main>`,
      ),
  },
};
export const isLibrary = (v: unknown): v is string => typeof v === "string" && Object.hasOwn(LIBRARIES, v);

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/** The files of a new project, by path relative to it: with its own parts in `look`, or on `library`. */
export function starterFiles(name: string, slug: string, look: Look = DEFAULT_LOOK, library?: string): Record<string, string> {
  const title = name.trim() || "New project";
  const heading = title.replace(/[{}<>`$\\]/g, "");
  const lib = library ? LIBRARIES[library] : undefined;
  const css = lib ? (lib.css ? "./styles.css" : undefined) : "./tokens.css";
  const [open, close] = lib?.wrap ?? ["", ""];
  return {
    "package.json": json({
      name: slug,
      version: "0.0.0",
      private: true,
      type: "module",
      scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
      dependencies: { react: "^19.2.0", "react-dom": "^19.2.0", "react-router": "^8.5.5", ...lib?.packages },
      devDependencies: { "@types/react": "^19.2.0", "@types/react-dom": "^19.2.0", "@vitejs/plugin-react": "^6.0.0", vite: "^8.0.0" },
    }),
    "tsconfig.json": json({
      compilerOptions: {
        target: "ES2022",
        lib: ["ES2023", "DOM", "DOM.Iterable"],
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        types: ["vite/client"],
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        allowImportingTsExtensions: true,
      },
      include: ["src", "vite.config.ts"],
    }),
    ".gitignore": "node_modules\ndist\n.env.local\n",
    "README.md": `# ${title}\n\nStarted with Inspa. \`npm run dev\` runs it.\n`,
    "index.html": `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${title.replace(/[<>&"]/g, "")}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n`,
    "vite.config.ts": `import react from "@vitejs/plugin-react";\n${lib?.vite ? `${lib.vite.import}\n` : ""}import { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [react()${lib?.vite ? `, ${lib.vite.plugin}` : ""}],\n});\n`,
    "src/main.tsx": `import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\n${lib?.imports ? `${lib.imports}\n` : ""}${css ? `import "${css}";\n` : ""}import { App } from "./App";\n\ncreateRoot(document.getElementById("root")!).render(\n  <StrictMode>\n    ${open}<App />${close}\n  </StrictMode>,\n);\n`,
    ...(lib
      ? { ...(lib.css ? { "src/styles.css": lib.css } : {}), "src/pages/Home.tsx": lib.app(heading) }
      : { ...partFiles(look), "src/pages/Home.tsx": homeFile(heading) }),
    "src/App.tsx": APP,
  };
}

const APP = `import { BrowserRouter, Route, Routes } from "react-router";
import { Home } from "./pages/Home";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />} />
      </Routes>
    </BrowserRouter>
  );
}
`;

const homeFile = (heading: string) => `import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Field } from "../components/Field";

export function Home() {
  return (
    <main style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)", maxWidth: 720, margin: "0 auto", padding: "var(--space-6)" }}>
      <h1 style={{ margin: 0, fontSize: "var(--text-2xl)" }}>${heading}</h1>
      <Card>
        <p style={{ margin: "0 0 var(--space-4)", color: "var(--color-text-2)" }}>Say what this page should be, and it is built here with your own parts.</p>
        <Field label="Search" />
        <div style={{ display: "flex", gap: "var(--space-2)", marginTop: "var(--space-4)" }}>
          <Button>Get started</Button>
          <Button variant="secondary">Not now</Button>
        </div>
      </Card>
    </main>
  );
}
`;

/** The eight parts and the styles they use. */
function partFiles(look: Look): Record<string, string> {
  const accent = COLORS[look.color];
  return {
    "src/tokens.css": `/* The colors, spaces, corners and lettering the app uses. */
:root {
  --color-accent: ${accent};
  --color-accent-soft: color-mix(in srgb, ${accent} 12%, #ffffff);
  --color-text: #16181d;
  --color-text-2: #5d6470;
  --color-surface: #ffffff;
  --color-subtle: #f5f6f8;
  --color-border: #e4e6eb;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;
  --radius-md: ${CORNERS[look.corners]};
  --radius-lg: calc(${CORNERS[look.corners]} + 4px);
  --text-md: 14px;
  --text-lg: 16px;
  --text-2xl: 28px;
  --font: ${LETTERING[look.lettering]};
}

body {
  margin: 0;
  font: var(--text-md) / 1.45 var(--font);
  color: var(--color-text);
  background: var(--color-subtle);
}
`,
    "src/components/Button.tsx": `import type { ButtonHTMLAttributes } from "react";

export function Button({ variant = "primary", style, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" }) {
  const primary = variant === "primary";
  return (
    <button
      type="button"
      {...rest}
      style={{
        height: 36,
        padding: "0 var(--space-4)",
        font: "inherit",
        fontWeight: 600,
        borderRadius: "var(--radius-md)",
        border: primary ? "1px solid transparent" : "1px solid var(--color-border)",
        color: primary ? "#fff" : "var(--color-text)",
        background: primary ? "var(--color-accent)" : "var(--color-surface)",
        ...style,
      }}
    />
  );
}
`,
    "src/components/Card.tsx": `import type { ReactNode } from "react";

export function Card({ children }: { children: ReactNode }) {
  return (
    <section style={{ padding: "var(--space-5)", background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-lg)" }}>
      {children}
    </section>
  );
}
`,
    "src/components/Field.tsx": `import type { InputHTMLAttributes } from "react";

export function Field({ label, style, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)", fontWeight: 600 }}>
      {label}
      <input
        {...rest}
        style={{ height: 36, padding: "0 var(--space-3)", font: "inherit", fontWeight: 400, borderRadius: "var(--radius-md)", border: "1px solid var(--color-border)", background: "var(--color-surface)", ...style }}
      />
    </label>
  );
}
`,
    "src/components/Select.tsx": `import type { SelectHTMLAttributes } from "react";

export function Select({ label, options, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; options: string[] }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)", fontWeight: 600 }}>
      {label}
      <select {...rest} style={{ height: 36, padding: "0 var(--space-3)", font: "inherit", fontWeight: 400, borderRadius: "var(--radius-md)", border: "1px solid var(--color-border)", background: "var(--color-surface)" }}>
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}
`,
    "src/components/Checkbox.tsx": `import type { InputHTMLAttributes } from "react";

export function Checkbox({ label, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
      <input type="checkbox" {...rest} style={{ width: 16, height: 16, margin: 0, accentColor: "var(--color-accent)" }} />
      {label}
    </label>
  );
}
`,
    "src/components/Badge.tsx": `import type { ReactNode } from "react";

export function Badge({ children }: { children: ReactNode }) {
  return (
    <span style={{ display: "inline-block", padding: "1px var(--space-2)", fontSize: 12, fontWeight: 600, borderRadius: "var(--radius-md)", color: "#fff", background: "var(--color-accent)" }}>
      {children}
    </span>
  );
}
`,
    "src/components/Table.tsx": `import type { ReactNode } from "react";

export function Table({ columns, rows }: { columns: string[]; rows: ReactNode[][] }) {
  const cell = { padding: "var(--space-3)", textAlign: "left", borderBottom: "1px solid var(--color-border)" } as const;
  return (
    <table style={{ width: "100%", borderCollapse: "collapse" }}>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c} scope="col" style={{ ...cell, fontWeight: 600, color: "var(--color-text-2)" }}>
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>
            {row.map((value, j) => (
              <td key={j} style={cell}>
                {value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
`,
    "src/components/Notice.tsx": `import type { ReactNode } from "react";

export function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div role="status" style={{ padding: "var(--space-3) var(--space-4)", borderRadius: "var(--radius-md)", background: "var(--color-accent-soft)" }}>
      <strong>{title}</strong>
      {children ? <div style={{ color: "var(--color-text-2)" }}>{children}</div> : null}
    </div>
  );
}
`,
  };
}

export interface NewProject {
  path: string;
  name: string;
  slug: string;
}

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", maxBuffer: 64 * 1024 * 1024, windowsHide: true }).toString();

/** `dir` is new, or an empty folder. */
export const isFree = (dir: string): boolean => {
  try {
    return readdirSync(dir).length === 0;
  } catch {
    return !existsSync(dir);
  }
};

/**
 * Commit a new project. Uses the person's git identity; without one, the commit is made as "inspa" so the first design
 * has something to start from.
 */
function commit(dir: string, name: string): void {
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["add", "-A"]);
  let named: boolean;
  try {
    named = !!git(dir, ["config", "user.email"]).trim();
  } catch {
    named = false;
  }
  const who = named ? [] : ["-c", "user.name=inspa", "-c", "user.email=inspa@localhost"];
  git(dir, [...who, "commit", "-q", "--no-gpg-sign", "-m", `Start ${name} with Inspa`]);
}

/** Write a new project into `dir` and commit it. `add` puts shadcn/ui's parts in (for tests; default `addLibrary`). */
export async function createProject(dir: string, name: string, start: { look?: Look; library?: string } = {}, add = addLibrary): Promise<NewProject> {
  const slug = projectSlug(name);
  for (const [file, text] of Object.entries(starterFiles(name, slug, start.look, start.library))) {
    const at = path.join(dir, file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, text, "utf8");
  }
  if (start.library === "shadcn") {
    try {
      await add(dir, "shadcn");
    } catch (e) {
      rmSync(dir, { recursive: true, force: true }); // it was new or empty
      throw e;
    }
  }
  const title = name.trim() || slug;
  commit(dir, title);
  return { path: dir, name: title, slug };
}

/** What a copy leaves behind: what is installed or built, the history, Inspa's own files, and settings with secrets. */
const LEFT = /(^|[\\/])(node_modules|\.git|\.inspa|dist|build|\.next|\.turbo|\.env(?!\.example|\.sample|\.template)[^\\/]*)([\\/]|$)/;

/** A project of its own with everything another one has: its components, styles and pages. */
export function copyProject(from: string, dir: string, name: string): NewProject {
  const slug = projectSlug(name);
  let files: string[] | null = null;
  try {
    // What git ignores is not part of the project.
    files = git(from, ["ls-files", "-co", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
  } catch {
    // not in git: everything but LEFT
  }
  try {
    if (files) for (const f of new Set(files)) if (!LEFT.test(f) && existsSync(path.join(from, f))) cpSync(path.join(from, f), path.join(dir, f));
    if (!files) cpSync(from, dir, { recursive: true, filter: (at) => !LEFT.test(path.relative(from, at)) });
    const manifest = path.join(dir, "package.json");
    if (existsSync(manifest)) writeFileSync(manifest, json({ ...(JSON.parse(readFileSync(manifest, "utf8")) as object), name: slug }), "utf8");
    commit(dir, name.trim() || slug);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true }); // it was new or empty
    throw e;
  }
  return { path: dir, name: name.trim() || slug, slug };
}
