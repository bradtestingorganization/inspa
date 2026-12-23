/**
 * The first page of a new project, ready made: four pages written with the starter's own parts, so they come in the color,
 * corners and lettering it was made in, or one page on the library it was made with. `starter.ts` makes the project with
 * no page; `POST /api/routes/first` (../route-wire-api.ts) writes the one the person picks and gives it the address `/`.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { LIBRARIES } from "./starter.js";

export interface FirstPage {
  id: string;
  name: string;
}

interface Template extends FirstPage {
  /** The parts in `src/components` it is made with. */
  parts: string[];
  /** The page: what comes before its component, and what the component draws. */
  before?: string;
  body: (title: string) => string;
}

const TEMPLATES: Template[] = [
  {
    id: "landing",
    name: "Landing page",
    parts: ["Badge", "Button", "Card"],
    before: `const reasons = [
  { title: "Quick to start", text: "Set it up in the morning and use it with your team after lunch." },
  { title: "Everything in one place", text: "Notes, files and decisions stay next to the work they belong to." },
  { title: "Made for small teams", text: "Nothing to train for, and no settings you will never touch." },
];`,
    body: (title) => `    <div style={{ background: "var(--color-surface)", minHeight: "100vh" }}>
      <header style={{ display: "flex", alignItems: "center", gap: "var(--space-5)", maxWidth: 1040, margin: "0 auto", padding: "var(--space-4) var(--space-6)" }}>
        <strong style={{ marginRight: "auto", fontSize: "var(--text-lg)" }}>${title}</strong>
        <a href="#why" style={{ color: "var(--color-text-2)", textDecoration: "none" }}>
          Why it works
        </a>
        <Button variant="secondary">Sign in</Button>
      </header>
      <main style={{ maxWidth: 1040, margin: "0 auto", padding: "72px var(--space-6)" }}>
        <section style={{ maxWidth: 640 }}>
          <Badge>New</Badge>
          <h1 style={{ margin: "var(--space-4) 0", fontSize: 48, lineHeight: 1.1, letterSpacing: "-0.02em" }}>The calm way to get work done together</h1>
          <p style={{ margin: "0 0 var(--space-5)", fontSize: 18, color: "var(--color-text-2)" }}>
            ${title} keeps your team on the same page, without another meeting.
          </p>
          <div style={{ display: "flex", gap: "var(--space-3)" }}>
            <Button>Get started</Button>
            <Button variant="secondary">See how it works</Button>
          </div>
        </section>
        <section id="why" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "var(--space-4)", marginTop: 72 }}>
          {reasons.map((reason) => (
            <Card key={reason.title}>
              <h2 style={{ margin: "0 0 var(--space-2)", fontSize: "var(--text-lg)" }}>{reason.title}</h2>
              <p style={{ margin: 0, color: "var(--color-text-2)" }}>{reason.text}</p>
            </Card>
          ))}
        </section>
      </main>
    </div>`,
  },
  {
    id: "dashboard",
    name: "Dashboard",
    parts: ["Badge", "Button", "Card", "Table"],
    before: `const numbers = [
  { label: "Active projects", value: "12" },
  { label: "Due this week", value: "5" },
  { label: "Finished this month", value: "23" },
];

const projects = [
  { name: "Website refresh", owner: "Ana Silva", due: "March 14", status: "On track" },
  { name: "Spring campaign", owner: "Tom Reed", due: "March 18", status: "At risk" },
  { name: "Customer interviews", owner: "Mei Chen", due: "March 21", status: "On track" },
  { name: "Billing update", owner: "Omar Haddad", due: "April 2", status: "Not started" },
];`,
    body: () => `    <main style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)", maxWidth: 1040, margin: "0 auto", padding: "var(--space-6)" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h1 style={{ margin: 0, fontSize: "var(--text-2xl)" }}>Dashboard</h1>
        <Button>New project</Button>
      </header>
      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "var(--space-4)" }}>
        {numbers.map((number) => (
          <Card key={number.label}>
            <div style={{ color: "var(--color-text-2)" }}>{number.label}</div>
            <div style={{ fontSize: "var(--text-2xl)", fontWeight: 600 }}>{number.value}</div>
          </Card>
        ))}
      </section>
      <Card>
        <h2 style={{ margin: "0 0 var(--space-3)", fontSize: "var(--text-lg)" }}>Projects</h2>
        <Table
          columns={["Name", "Owner", "Due", "Status"]}
          rows={projects.map((project) => [project.name, project.owner, project.due, <Badge key="status">{project.status}</Badge>])}
        />
      </Card>
    </main>`,
  },
  {
    id: "sign-in",
    name: "Sign in",
    parts: ["Button", "Card", "Checkbox", "Field"],
    body: (title) => `    <main style={{ display: "grid", placeItems: "center", minHeight: "100vh", padding: "var(--space-5)", boxSizing: "border-box" }}>
      <div style={{ width: "100%", maxWidth: 380 }}>
        <Card>
          <h1 style={{ margin: "0 0 var(--space-1)", fontSize: "var(--text-2xl)" }}>Welcome back</h1>
          <p style={{ margin: "0 0 var(--space-5)", color: "var(--color-text-2)" }}>Sign in to ${title}.</p>
          <form onSubmit={(event) => event.preventDefault()} style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
            <Field label="Email" type="email" placeholder="you@example.com" autoComplete="email" />
            <Field label="Password" type="password" autoComplete="current-password" />
            <Checkbox label="Keep me signed in" />
            <Button type="submit">Sign in</Button>
          </form>
        </Card>
        <p style={{ textAlign: "center", color: "var(--color-text-2)" }}>
          New here?{" "}
          <a href="#create" style={{ color: "var(--color-accent)" }}>
            Create an account
          </a>
        </p>
      </div>
    </main>`,
  },
  {
    id: "settings",
    name: "Settings",
    parts: ["Button", "Card", "Checkbox", "Field", "Select"],
    body: () => `    <main style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)", maxWidth: 640, margin: "0 auto", padding: "var(--space-6)" }}>
      <h1 style={{ margin: 0, fontSize: "var(--text-2xl)" }}>Settings</h1>
      <Card>
        <h2 style={{ margin: "0 0 var(--space-4)", fontSize: "var(--text-lg)" }}>Profile</h2>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
          <Field label="Name" defaultValue="Ana Silva" autoComplete="name" />
          <Field label="Email" type="email" defaultValue="ana@example.com" autoComplete="email" />
          <Select label="Language" options={["English", "Français", "Deutsch", "Español"]} />
        </div>
      </Card>
      <Card>
        <h2 style={{ margin: "0 0 var(--space-4)", fontSize: "var(--text-lg)" }}>Email me about</h2>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          <Checkbox label="Comments and mentions" defaultChecked />
          <Checkbox label="A weekly summary" defaultChecked />
          <Checkbox label="News about new features" />
        </div>
      </Card>
      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <Button>Save changes</Button>
        <Button variant="secondary">Cancel</Button>
      </div>
    </main>`,
  },
];

const read = (root: string, file: string): string => {
  try {
    return readFileSync(path.join(root, file), "utf8");
  } catch {
    return "";
  }
};

function libraryOf(root: string): (typeof LIBRARIES)[string] | undefined {
  try {
    const { dependencies = {} } = JSON.parse(read(root, "package.json")) as { dependencies?: Record<string, string> };
    // HeroUI and shadcn/ui both bring Tailwind; shadcn/ui's parts are files of the project.
    const id = existsSync(path.join(root, "src/components/ui/button.tsx"))
      ? "shadcn"
      : Object.keys(LIBRARIES).find((l) => l !== "shadcn" && Object.keys(LIBRARIES[l]!.packages)[0]! in dependencies);
    return id ? LIBRARIES[id] : undefined;
  } catch {
    return undefined;
  }
}

/** The pages the project at `root` can start with; none when it has neither the starter's parts nor a library Inspa starts from. */
export function firstPages(root: string): FirstPage[] {
  const own = TEMPLATES.filter((t) => t.parts.every((p) => existsSync(path.join(root, `src/components/${p}.tsx`))));
  if (own.length) return own.map(({ id, name }) => ({ id, name }));
  return libraryOf(root) ? [{ id: "simple", name: "Simple page" }] : [];
}

/** The code of first page `id` for the project at `root`, drawn by the component `Home`; undefined when it has no such page. */
export function firstPageCode(root: string, id: string): string | undefined {
  if (!firstPages(root).some((p) => p.id === id)) return undefined;
  const title = (/<title>([^<]*)<\/title>/.exec(read(root, "index.html"))?.[1] ?? "").replace(/[{}<>`$\\]/g, "").trim() || "Your app";
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return libraryOf(root)!.app(title);
  const imports = t.parts.map((p) => `import { ${p} } from "../components/${p}";`).join("\n");
  return `${imports}\n${t.before ? `\n${t.before}\n` : ""}\nexport function Home() {\n  return (\n${t.body(title)}\n  );\n}\n`;
}
