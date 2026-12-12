/**
 * Start from zero (Ink v8, ui-revamp §12.13): a new React + Vite project, written from a small built-in starter into
 * the projects folder (`projectsRoot`, where clones go too) and committed, so the first screen the agent writes is
 * already a route in a real repo. The starter has tokens, two components and the inspa Vite plugin; its dependencies
 * are installed by the launcher's install step when the project opens.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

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

/** A folder under `root` for `slug` that does not exist yet: `slug`, then `slug-2`, `slug-3`… */
export function freeFolder(root: string, slug: string): string {
  for (let i = 1; i < 1000; i++) {
    const dir = path.join(root, i === 1 ? slug : `${slug}-${i}`);
    if (!existsSync(dir)) return dir;
  }
  throw new Error(`Too many projects named ${slug} in ${root}`);
}

/**
 * The starter kits (Ink v8, change list C2): `kit` has tokens, a Button and a Card; `shell` adds an app shell (a side
 * navigation and a content area) for a product with several screens; `blank` is the tokens alone.
 */
export const STARTER_KITS = ["kit", "shell", "blank"] as const;
export type StarterKit = (typeof STARTER_KITS)[number];
export const isStarterKit = (v: unknown): v is StarterKit =>
  typeof v === "string" && (STARTER_KITS as readonly string[]).includes(v);

/** The starter's files, by path relative to the project. `pluginVersion` is the inspa Vite plugin's range. */
export function starterFiles(
  name: string,
  slug: string,
  pluginVersion: string,
  kit: StarterKit = "kit",
): Record<string, string> {
  const files = kitFiles(name, slug, pluginVersion);
  const heading = (name.trim() || "New project").replace(/[{}<>`$\\]/g, "");
  if (kit === "blank") {
    delete files["src/components/Button.tsx"];
    delete files["src/components/Card.tsx"];
    files["src/App.tsx"] =
      `export function App() {\n  return (\n    <main style={{ padding: "var(--space-6)" }}>\n      <h1 style={{ margin: 0, fontSize: "var(--text-2xl)" }}>${heading}</h1>\n    </main>\n  );\n}\n`;
  } else if (kit === "shell") {
    files["src/components/Shell.tsx"] =
      `import type { ReactNode } from "react";\n\nexport function Shell({ nav, children }: { nav: string[]; children: ReactNode }) {\n  return (\n    <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", minHeight: "100vh" }}>\n      <nav style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)", padding: "var(--space-5) var(--space-3)", background: "var(--color-surface)", borderRight: "1px solid var(--color-border)" }}>\n        {nav.map((item, i) => (\n          <a key={item} href="#" style={{ padding: "var(--space-2) var(--space-3)", borderRadius: "var(--radius-md)", color: i === 0 ? "var(--color-accent)" : "var(--color-text-2)", background: i === 0 ? "var(--color-accent-soft)" : "transparent", textDecoration: "none" }}>\n            {item}\n          </a>\n        ))}\n      </nav>\n      <main style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)", padding: "var(--space-6)" }}>{children}</main>\n    </div>\n  );\n}\n`;
    files["src/App.tsx"] =
      `import { Button } from "./components/Button";\nimport { Card } from "./components/Card";\nimport { Shell } from "./components/Shell";\n\nexport function App() {\n  return (\n    <Shell nav={["Overview", "Settings"]}>\n      <h1 style={{ margin: 0, fontSize: "var(--text-2xl)" }}>${heading}</h1>\n      <Card>\n        <p style={{ margin: "0 0 var(--space-4)", color: "var(--color-text-2)" }}>Describe the next screen in inspa and your agent writes it here, inside this shell.</p>\n        <Button>Get started</Button>\n      </Card>\n    </Shell>\n  );\n}\n`;
  }
  return files;
}

function kitFiles(
  name: string,
  slug: string,
  pluginVersion: string,
): Record<string, string> {
  const title = name.trim() || "New project";
  const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
  return {
    "package.json": json({
      name: slug,
      version: "0.0.0",
      private: true,
      type: "module",
      scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
      dependencies: { react: "^19.2.0", "react-dom": "^19.2.0" },
      devDependencies: {
        "@inspa/vite-plugin": pluginVersion,
        "@types/react": "^19.2.0",
        "@types/react-dom": "^19.2.0",
        "@vitejs/plugin-react": "^6.0.0",
        vite: "^8.0.0",
      },
    }),
    ".gitignore": "node_modules\ndist\n",
    "README.md": `# ${title}\n\nStarted with inspa. \`npm run dev\` runs it; \`npx inspa\` opens it on the canvas.\n`,
    "index.html": `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${title.replace(/[<>&"]/g, "")}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n`,
    "vite.config.ts": `import react from "@vitejs/plugin-react";\nimport inspa from "@inspa/vite-plugin";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [react(), inspa()],\n});\n`,
    "src/main.tsx": `import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport "./tokens.css";\nimport { App } from "./App";\n\ncreateRoot(document.getElementById("root")!).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n`,
    "src/tokens.css": `/* Design tokens: every colour, space and radius the app uses. inspa checks edits against them. */\n:root {\n  --color-accent: #0f6e66;\n  --color-accent-soft: #e2f0ee;\n  --color-text: #16181d;\n  --color-text-2: #5d6470;\n  --color-surface: #ffffff;\n  --color-subtle: #f5f6f8;\n  --color-border: #e4e6eb;\n  --space-1: 4px;\n  --space-2: 8px;\n  --space-3: 12px;\n  --space-4: 16px;\n  --space-5: 24px;\n  --space-6: 32px;\n  --radius-md: 8px;\n  --radius-lg: 12px;\n  --text-md: 14px;\n  --text-lg: 16px;\n  --text-2xl: 28px;\n}\n\nbody {\n  margin: 0;\n  font: var(--text-md) / 1.45 ui-sans-serif, system-ui, sans-serif;\n  color: var(--color-text);\n  background: var(--color-subtle);\n}\n`,
    "src/components/Button.tsx": `import type { ButtonHTMLAttributes } from "react";\n\nexport function Button({ variant = "primary", style, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" }) {\n  const primary = variant === "primary";\n  return (\n    <button\n      {...rest}\n      style={{\n        height: 36,\n        padding: "0 var(--space-4)",\n        font: "inherit",\n        fontWeight: 500,\n        borderRadius: "var(--radius-md)",\n        border: primary ? "1px solid transparent" : "1px solid var(--color-border)",\n        color: primary ? "#fff" : "var(--color-text)",\n        background: primary ? "var(--color-accent)" : "var(--color-surface)",\n        ...style,\n      }}\n    />\n  );\n}\n`,
    "src/components/Card.tsx": `import type { ReactNode } from "react";\n\nexport function Card({ children }: { children: ReactNode }) {\n  return (\n    <section style={{ padding: "var(--space-5)", background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: "var(--radius-lg)" }}>\n      {children}\n    </section>\n  );\n}\n`,
    "src/App.tsx": `import { Button } from "./components/Button";\nimport { Card } from "./components/Card";\n\nexport function App() {\n  return (\n    <main style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)", padding: "var(--space-6)" }}>\n      <h1 style={{ margin: 0, fontSize: "var(--text-2xl)" }}>${title.replace(/[{}<>`$\\]/g, "")}</h1>\n      <Card>\n        <p style={{ margin: "0 0 var(--space-4)", color: "var(--color-text-2)" }}>Describe the next screen in inspa and your agent writes it here, with these components and tokens.</p>\n        <Button>Get started</Button>\n      </Card>\n    </main>\n  );\n}\n`,
  };
}

export interface NewProject {
  path: string;
  name: string;
  slug: string;
}

const git = (cwd: string, args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/**
 * Write a new project under `root` and commit it. Uses the designer's git identity; without one, the first commit is
 * made as "inspa" so the repo has a base the session can diff against (the designer's own commits come after).
 */
export function createProject(
  root: string,
  name: string,
  pluginVersion: string,
  kit: StarterKit = "kit",
): NewProject {
  const slug = projectSlug(name);
  mkdirSync(root, { recursive: true });
  const dir = freeFolder(root, slug);
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(
    starterFiles(name, slug, pluginVersion, kit),
  )) {
    const at = path.join(dir, file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, text, "utf8");
  }
  commitNewRepo(dir, `Start ${name.trim() || slug} with inspa`);
  return { path: dir, name: name.trim() || slug, slug };
}

/**
 * Make `dir` a git repo with everything in it as one commit (the starter, the sample app). Uses the designer's git
 * identity; without one, the commit is made as "inspa" so the session has a base to diff against.
 */
export function commitNewRepo(dir: string, message: string): void {
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["add", "-A"]);
  let named: boolean;
  try {
    named = !!git(dir, ["config", "user.email"]);
  } catch {
    named = false;
  }
  const who = named
    ? []
    : ["-c", "user.name=inspa", "-c", "user.email=inspa@localhost"];
  git(dir, [...who, "commit", "-q", "--no-gpg-sign", "-m", message]);
}
