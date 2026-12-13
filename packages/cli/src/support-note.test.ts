// The note a project gets on open (#1532, master doc › PM-Specs-ON: ON-2) is the support matrix's verdict, word for word,
// in the CLI and in the launcher's open answer; Next 16 on Turbopack has rows; React 19.0 gets its fix and the init diff.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeSupport, findSupport, SUPPORT, supportTableMarkdown } from "./doctor-support.js";
import { gitState, planInit } from "./init-plan.js";
import { startLauncherServer, type LauncherServer } from "./launcher/server.js";
import { openNote, renderOpenNote, supportSentence } from "./support-note.js";

const repo = fileURLToPath(new URL("../../../", import.meta.url));

describe("the support matrix on Next 16 (Turbopack)", () => {
  it("has App and Pages Router rows on Turbopack with a verdict, not 'untested' for want of a row", () => {
    const app = findSupport("next", "app-turbopack", "19.2.1");
    expect(app?.zeroConfig).toMatchObject({ status: "partial", ticket: 950 });
    expect(app?.zeroConfig.note).toMatch(/Server Component/);
    // #950 in plain words: the frame's build status is not read on Turbopack.
    expect(app?.zeroConfig.note).toMatch(/does not show build errors/);
    expect(app?.plugin.status).toBe("untested");
    const pages = findSupport("next", "pages-turbopack", "19.2.1");
    expect(pages).not.toBeNull();
    expect(pages?.zeroConfig.note).toMatch(/no fixture opens a Pages Router app on Turbopack yet/);
    expect(supportTableMarkdown()).toContain(
      "| Next.js, App Router, Turbopack | 19 | untested: no fixture runs the Next.js plugin on Turbopack yet | partly supported (#950): ",
    );
  });

  it("every row's fixture exists where the row says, and the e2e specs open the Turbopack fixture", () => {
    for (const row of SUPPORT) {
      if (!row.fixture) continue;
      const dir =
        row.fixtureIn === "e2e" ? path.join(repo, "e2e", "fixtures", row.fixture) : path.join(repo, "scripts", "compat", "test", "fixtures", row.fixture);
      expect(existsSync(dir), `${row.fixture} (${row.fixtureIn ?? "compat"})`).toBe(true);
    }
    // The fixture is Next 16 on Turbopack (next dev, no --webpack) with an App Router, so detection lands on that row.
    const pkg = JSON.parse(readFileSync(path.join(repo, "e2e", "fixtures", "next16-app", "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    expect(pkg.dependencies.next).toMatch(/^\^?16\./);
    expect(pkg.scripts.dev).not.toContain("--webpack");
    // What the row claims is what these specs measure: open + overlay ready, select + direct edit through the launcher.
    expect(readFileSync(path.join(repo, "e2e", "onboarding-fixtures.spec.ts"), "utf8")).toContain('name: "next16-app"');
    expect(readFileSync(path.join(repo, "e2e", "first-change.spec.ts"), "utf8")).toContain('fixture: "next16-app"');
  });
});

describe("the note on open", () => {
  let tmp: string;
  let server: LauncherServer;

  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  /** A Next 16 App Router app (Turbopack by default) with React installed. */
  const next16 = (name: string): string => {
    const root = path.join(tmp, name);
    write(
      path.join(root, "package.json"),
      JSON.stringify({ name, scripts: { dev: "next dev" }, dependencies: { next: "16.0.10", react: "19.2.1", "react-dom": "19.2.1" } }),
    );
    write(path.join(root, "node_modules", "react", "package.json"), JSON.stringify({ name: "react", version: "19.2.1" }));
    write(path.join(root, "app", "page.jsx"), "export default function Page() {\n  return <h1>Hi</h1>;\n}\n");
    return root;
  };
  /** A Vite app on React `react` with a vite.config inspa init can edit. */
  const vite = (name: string, react: string): string => {
    const root = path.join(tmp, name);
    write(
      path.join(root, "package.json"),
      JSON.stringify({
        name,
        scripts: { dev: "vite" },
        dependencies: { react, "react-dom": react },
        devDependencies: { vite: "^6.0.0", "@vitejs/plugin-react": "^4.0.0" },
      }),
    );
    write(path.join(root, "node_modules", "react", "package.json"), JSON.stringify({ name: "react", version: react }));
    write(
      path.join(root, "vite.config.ts"),
      'import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({\n  plugins: [react()],\n});\n',
    );
    return root;
  };
  const open = async (folder: string) => {
    const res = await fetch(new URL("/api/launcher/open", server.url), {
      method: "POST",
      headers: { "content-type": "application/json", "x-inspa-token": server.token },
      body: JSON.stringify({ path: folder }),
    });
    return { status: res.status, body: (await res.json()) as { editorUrl?: string; note?: { text: string; fix?: string; init?: string } } };
  };

  beforeEach(async () => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-support-note-")));
    vi.stubEnv("INSPA_CONFIG_DIR", path.join(tmp, "config"));
    server = await startLauncherServer({
      port: 0,
      sessions: {
        open: async (folder) => ({ root: folder, editorUrl: "http://127.0.0.1:4500/", pid: 1 }),
        list: () => [],
        stop: async () => false,
        closeAll: async () => {},
      },
    });
  });
  afterEach(async () => {
    await server.close();
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("Next 16 on Turbopack: the launcher answers the matrix's verdict, the same words the CLI prints", async () => {
    const root = next16("shop");
    const row = findSupport("next", "app-turbopack", "19.2.1")!;
    const expected = `Next.js, App Router, Turbopack, React 19.2.1, without a build plugin: ${describeSupport(row.zeroConfig)}.`;
    const res = await open(root);
    expect(res.status).toBe(200);
    expect(res.body.note).toEqual({ text: expected });
    expect(openNote(root)).toEqual(res.body.note);
    expect(renderOpenNote(res.body.note!)).toBe(`${expected}\n`);
  });

  it("with @inspa/next in package.json the note is the plugin mode's verdict", () => {
    const root = next16("shop-plugin");
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ ...pkg, devDependencies: { "@inspa/next": "^0.2.0" } }));
    expect(openNote(root)?.text).toBe(
      "Next.js, App Router, Turbopack, React 19.2.1, with the Inspa build plugin: untested: no fixture runs the Next.js plugin on Turbopack yet.",
    );
  });

  it("React 19.0: one sentence, the fix, and the inspa init diff that adds the plugin", async () => {
    const root = vite("old-react", "19.0.0");
    const res = await open(root);
    expect(res.status).toBe(200);
    const note = res.body.note!;
    expect(note.text).toBe(
      "Vite, plugin-react (Babel or Oxc), React 19.0.0, without a build plugin: not supported: React 19.0 does not record where an element was written; React 19.1 or later does.",
    );
    expect(note.fix).toBe("Update React to 19.1 or later, or add the Inspa build plugin with `inspa init`, which makes this change:");
    expect(note.init).toContain("vite.config.ts");
    expect(note.init).toMatch(/^\+.*inspa/m);
    // Outside git, the init text is the change only: it starts at the diff, with no git sentence (#1866, master doc › Terms).
    expect(gitState(path.join(root, "vite.config.ts"))).toBe("unknown");
    expect(note.init!.startsWith("--- a/vite.config.ts\n")).toBe(true);
    expect(note.init).not.toMatch(/\bgit\b|Note:/);
    expect(note.init).toBe(planInit(root).files[0]!.diff);
    expect(openNote(root)).toEqual(note);
    // Read only: nothing was written.
    expect(readFileSync(path.join(root, "vite.config.ts"), "utf8")).not.toContain("inspa");
  });

  it("a supported stack gets no note", async () => {
    const res = await open(vite("fresh", "19.1.0"));
    expect(res.status).toBe(200);
    expect(res.body.note).toBeUndefined();
    expect(supportSentence({ framework: "vite", vite: { reactPlugin: "babel" } as never, next: null }, "19.1.0", false)).toBeNull();
  });
});
