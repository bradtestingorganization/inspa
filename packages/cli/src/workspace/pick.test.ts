// Monorepos: which app `inspa` opens (#1440). An in-memory workspace, an injected prompt, a temp store.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs, UsageError } from "../args.js";
import { formatApps, pickApp, PickError, readRememberedApp, rememberApp, resolveApp } from "./pick.js";
import type { WorkspaceFs } from "./workspace.js";

/** An in-memory fs: paths map to file contents; a folder exists when a file is under it. */
function memFs(files: Record<string, string>): WorkspaceFs {
  const paths = Object.keys(files);
  return {
    readFile: (p) => files[p] ?? null,
    exists: (p) => paths.some((f) => f === p || f.startsWith(p + "/")),
    listDirs: (p) => [
      ...new Set(paths.filter((f) => f.startsWith(p + "/") && f.slice(p.length + 1).includes("/")).map((f) => f.slice(p.length + 1).split("/")[0] ?? "")),
    ],
  };
}
const json = (value: unknown) => JSON.stringify(value);
const reactApp = (name: string) => json({ name, scripts: { dev: "vite" }, dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } });
const lib = (name: string) => json({ name, dependencies: { react: "^19.0.0" } });

const R = "/repo";
function workspace(apps: string[]): WorkspaceFs {
  const files: Record<string, string> = {
    [`${R}/.git/HEAD`]: "ref: refs/heads/main",
    [`${R}/package.json`]: json({ name: "acme", private: true, scripts: { dev: "turbo dev" } }),
    [`${R}/pnpm-workspace.yaml`]: "packages:\n  - apps/*\n  - packages/*\n",
    [`${R}/pnpm-lock.yaml`]: "",
    [`${R}/turbo.json`]: "{}",
    [`${R}/packages/ui/package.json`]: lib("@acme/ui"),
    [`${R}/packages/ui/src/Button.tsx`]: "",
  };
  for (const app of apps) {
    files[`${R}/apps/${app}/package.json`] = reactApp(`@acme/${app}`);
    files[`${R}/apps/${app}/vite.config.ts`] = "export default {}";
    files[`${R}/apps/${app}/src/main.tsx`] = "";
  }
  return memFs(files);
}

describe("picking the app in a monorepo (#1440)", () => {
  let tmp: string;
  let file: string;
  let said: string;
  const out = (text: string) => void (said += text);
  /** A prompt that answers from a list and records the questions. */
  const answers = (...lines: string[]) => {
    const asked: string[] = [];
    const ask = (question: string) => {
      asked.push(question);
      const next = lines.shift();
      return next === undefined ? Promise.reject(new Error("closed")) : Promise.resolve(next);
    };
    return { ask, asked };
  };

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "inspa-pick-"));
    file = join(tmp, "config", "workspace-apps.json");
    said = "";
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("one app: uses it without asking, from the root or from a sibling package", async () => {
    const fs = workspace(["web"]);
    for (const cwd of [R, `${R}/packages/ui`, `${R}/packages/ui/src`]) {
      const { ask, asked } = answers();
      const picked = await pickApp({ cwd, fs, file, ask, out });
      expect([picked.dir, picked.how, asked]).toEqual([`${R}/apps/web`, "only", []]);
    }
    expect(said).toContain("Opening @acme/web (apps/web)");
  });

  it("inside an app: that app, without asking and without a word", async () => {
    const fs = workspace(["web", "admin"]);
    const here = await pickApp({ cwd: `${R}/apps/admin`, fs, file, out });
    expect([here.dir, here.how, said]).toEqual([`${R}/apps/admin`, "cwd", ""]);
    const deeper = await pickApp({ cwd: `${R}/apps/admin/src`, fs, file, out });
    expect([deeper.dir, deeper.how]).toEqual([`${R}/apps/admin`, "inside"]);
  });

  it("a folder that is no workspace at all is used as it is", async () => {
    const fs = memFs({ "/solo/package.json": reactApp("solo"), "/solo/vite.config.ts": "" });
    expect((await pickApp({ cwd: "/solo", fs, file, out })).dir).toBe("/solo");
    const empty = memFs({ "/nothing/readme.md": "" });
    expect(await pickApp({ cwd: "/nothing", fs: empty, file, out })).toMatchObject({ dir: "/nothing", app: null, how: "cwd" });
  });

  it("many apps in a terminal: a numbered list, a question, and the answer by number, name or folder", async () => {
    const fs = workspace(["web", "admin", "docs"]);
    const byNumber = answers("2");
    const picked = await pickApp({ cwd: R, fs, file, ask: byNumber.ask, out });
    expect(said).toMatch(/This workspace has 3 apps:\n\s+1\. @acme\/admin\s+apps\/admin\s+Vite\n\s+2\. @acme\/docs/);
    expect(byNumber.asked).toEqual(["Which app? (1-3) "]);
    expect([picked.dir, picked.how]).toEqual([`${R}/apps/docs`, "asked"]);
    expect((await pickApp({ cwd: R, fs, file, ask: answers("web").ask, out })).dir).toBe(`${R}/apps/web`);
    expect((await pickApp({ cwd: `${R}/packages/ui`, fs, file, ask: answers("../../apps/admin").ask, out })).dir).toBe(`${R}/apps/admin`);
  });

  it("asks again after a wrong answer, and gives up with the list when no answer comes", async () => {
    const fs = workspace(["web", "admin"]);
    const wrong = answers("9", "", "nope");
    await expect(pickApp({ cwd: R, fs, file, ask: wrong.ask, out })).rejects.toThrow(/No app was chosen[\s\S]*--app <name\|path>[\s\S]*@acme\/web/);
    expect(wrong.asked).toHaveLength(3);
    expect(said).toContain("Type a number from 1 to 2");
    await expect(pickApp({ cwd: R, fs, file, ask: answers().ask, out })).rejects.toBeInstanceOf(PickError);
    expect(readRememberedApp(file, R)).toBeNull();
  });

  it("many apps and no terminal: fails with the list and the flag to pass, and guesses nothing", async () => {
    const fs = workspace(["web", "admin"]);
    rememberApp(file, R, "apps/web"); // even a remembered app is not opened unasked
    const failed = await pickApp({ cwd: R, fs, file, out }).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(PickError);
    const message = (failed as Error).message;
    expect(message).toContain("has 2 apps, and there is no terminal to ask");
    expect(message).toMatch(/@acme\/admin\s+apps\/admin\s+Vite/);
    expect(message).toMatch(/@acme\/web\s+apps\/web\s+Vite\s+\(last used\)/);
    expect(message).toContain("--app <name|path>, for example: inspa --app @acme/admin");
  });

  it("--app selects by package name, short name, or folder, and skips the question", async () => {
    const fs = workspace(["web", "admin"]);
    const { ask, asked } = answers();
    for (const [cwd, app] of [
      [R, "@acme/admin"],
      [R, "admin"],
      [R, "apps/admin"],
      [R, "./apps/admin/"],
      [R, `${R}/apps/admin`],
      [`${R}/apps/web`, "../admin"],
      [`${R}/apps/web`, "apps/admin"],
    ] as const) {
      const picked = await pickApp({ cwd, app, fs, file, ask, out });
      expect([app, picked.dir, picked.how]).toEqual([app, `${R}/apps/admin`, "flag"]);
    }
    expect(asked).toEqual([]);
  });

  it("--app that names no app, or a library, fails with the list", async () => {
    const fs = workspace(["web", "admin"]);
    for (const app of ["shop", "@acme/ui", "packages/ui"]) {
      const failed = await pickApp({ cwd: R, app, fs, file, out }).catch((e: unknown) => e);
      expect(failed).toBeInstanceOf(PickError);
      expect((failed as Error).message).toMatch(new RegExp(`--app ${app} is not one of the apps in /repo[\\s\\S]*@acme/admin[\\s\\S]*@acme/web`));
    }
    const none = memFs({ "/nothing/readme.md": "" });
    expect(() => resolveApp({ cwd: "/nothing", app: "web", fs: none, file })).toThrow(/no runnable React app/);
  });

  it("remembers the last choice outside the repo and offers it as the default", async () => {
    const fs = workspace(["web", "admin", "docs"]);
    await pickApp({ cwd: R, fs, file, ask: answers("web").ask, out });
    expect(readRememberedApp(file, R)).toBe("apps/web");
    expect(file.startsWith(R)).toBe(false);
    said = "";
    const again = answers("");
    const picked = await pickApp({ cwd: R, fs, file, ask: again.ask, out });
    expect(again.asked).toEqual(["Which app? [3] "]);
    expect(said).toMatch(/3\. @acme\/web\s+apps\/web\s+Vite\s+\(last used\)/);
    expect(picked.dir).toBe(`${R}/apps/web`);
    // --app is remembered too, per workspace root.
    await pickApp({ cwd: R, app: "docs", fs, file, out });
    expect(readRememberedApp(file, R)).toBe("apps/docs");
    expect(readRememberedApp(file, "/elsewhere")).toBeNull();
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ workspaces: { [R]: "apps/docs" } });
  });

  it("a remembered app that no longer exists is ignored: no default, and Enter asks again", async () => {
    rememberApp(file, R, "apps/shop");
    const fs = workspace(["web", "admin"]);
    const { ask, asked } = answers("", "1");
    const picked = await pickApp({ cwd: R, fs, file, ask, out });
    expect(asked).toEqual(["Which app? (1-2) ", "Which app? (1-2) "]);
    expect(said).not.toContain("last used");
    expect(picked.dir).toBe(`${R}/apps/admin`);
    expect(readRememberedApp(file, R)).toBe("apps/admin");
  });

  it("a store that is not JSON, or cannot be written, is ignored", async () => {
    const fs = workspace(["web", "admin"]);
    const broken = join(tmp, "broken.json");
    writeFileSync(broken, "{not json");
    expect(readRememberedApp(broken, R)).toBeNull();
    const blocked = join(broken, "under-a-file", "workspace-apps.json");
    expect((await pickApp({ cwd: R, fs, file: blocked, ask: answers("1").ask, out })).dir).toBe(`${R}/apps/admin`);
  });

  it("resolveApp answers 'choose' with the apps and the remembered one, for a picker screen", () => {
    const fs = workspace(["web", "admin"]);
    rememberApp(file, R, "apps/web");
    const resolved = resolveApp({ cwd: R, fs, file });
    expect(resolved.kind).toBe("choose");
    if (resolved.kind !== "choose") return;
    expect(resolved.apps.map((a) => a.path)).toEqual(expect.arrayContaining(["apps/admin", "apps/web"]));
    expect(resolved.remembered?.path).toBe("apps/web");
    expect(formatApps(resolved.apps)).not.toMatch(/\d\./);
  });

  describe("a workspace root is a workspace first", () => {
    const viteDeps = { vite: "^8.0.0", typescript: "^5.0.0", turbo: "^2.0.0" };
    /** The two-app workspace with another root package.json (and extra root files). */
    const withRoot = (manifest: Record<string, unknown>, extra: Record<string, string> = {}): WorkspaceFs => {
      const files: Record<string, string> = { ...extra };
      const base = workspace(["web", "admin"]);
      for (const f of [
        ".git/HEAD",
        "pnpm-workspace.yaml",
        "pnpm-lock.yaml",
        "turbo.json",
        "packages/ui/package.json",
        "apps/web/package.json",
        "apps/web/vite.config.ts",
        "apps/admin/package.json",
        "apps/admin/vite.config.ts",
      ]) {
        files[`${R}/${f}`] = base.readFile(`${R}/${f}`) ?? "";
      }
      files[`${R}/package.json`] = json(manifest);
      return memFs(files);
    };

    it("dev dependencies hoisted to the root and `turbo dev`: the list, from the root as from a package", async () => {
      const fs = withRoot({ name: "acme", private: true, scripts: { dev: "turbo dev" }, devDependencies: viteDeps });
      for (const cwd of [R, `${R}/packages/ui`]) {
        const resolved = resolveApp({ cwd, fs, file });
        expect(resolved.kind).toBe("choose");
        if (resolved.kind === "choose") expect(resolved.apps.map((a) => a.path).sort()).toEqual(["apps/admin", "apps/web"]);
      }
      await expect(pickApp({ cwd: R, fs, file, out })).rejects.toThrow(/has 2 apps, and there is no terminal/);
      expect((await pickApp({ cwd: R, fs, file, ask: answers("web").ask, out })).dir).toBe(`${R}/apps/web`);
    });

    it("a root with React, a framework and a script that starts the others is not an app", () => {
      for (const dev of [
        "turbo dev",
        "turbo run dev --parallel",
        "nx run-many -t serve",
        "pnpm -r dev",
        "pnpm --filter web dev",
        "npm run dev --workspaces",
        'concurrently "npm:dev:*"',
        "run-p dev:*",
        "lerna run dev",
        "yarn workspaces foreach run dev",
      ]) {
        const fs = withRoot(
          { name: "acme", scripts: { dev }, dependencies: { react: "^19.0.0" }, devDependencies: viteDeps },
          { [`${R}/index.html`]: "", [`${R}/vite.config.ts`]: "" },
        );
        const resolved = resolveApp({ cwd: R, fs, file });
        expect([dev, resolved.kind, resolved.kind === "choose" && resolved.apps.map((a) => a.path).sort()]).toEqual([
          dev,
          "choose",
          ["apps/admin", "apps/web"],
        ]);
      }
      // A direct dev server but no page or routes of its own: not an app either.
      const bare = withRoot({ name: "acme", scripts: { dev: "vite" }, dependencies: { react: "^19.0.0" }, devDependencies: viteDeps });
      const resolved = resolveApp({ cwd: R, fs: bare, file });
      expect(resolved.kind === "choose" && resolved.apps.map((a) => a.path).sort()).toEqual(["apps/admin", "apps/web"]);
    });

    it("a root that is a real app is listed alongside the others, not chosen silently", async () => {
      const fs = withRoot(
        { name: "acme-site", scripts: { dev: "vite" }, dependencies: { react: "^19.0.0" }, devDependencies: viteDeps },
        { [`${R}/index.html`]: "", [`${R}/vite.config.ts`]: "", [`${R}/src/main.tsx`]: "" },
      );
      for (const cwd of [R, `${R}/src`]) {
        const resolved = resolveApp({ cwd, fs, file });
        expect(resolved.kind).toBe("choose");
        if (resolved.kind === "choose") expect(resolved.apps.map((a) => a.path)).toEqual(expect.arrayContaining([".", "apps/admin", "apps/web"]));
      }
      await expect(pickApp({ cwd: R, fs, file, out })).rejects.toThrow(/has 3 apps/);
      expect(await pickApp({ cwd: R, app: ".", fs, file, out })).toMatchObject({ dir: R, how: "flag" });
      expect(await pickApp({ cwd: R, app: "acme-site", fs, file, out })).toMatchObject({ dir: R, how: "flag" });
      // Inside another app nothing changes.
      expect(await pickApp({ cwd: `${R}/apps/web`, fs, file, out })).toMatchObject({ dir: `${R}/apps/web`, how: "cwd" });
    });

    it("a root that is the workspace's only app opens without a question", async () => {
      const fs = memFs({
        [`${R}/package.json`]: json({
          name: "site",
          workspaces: ["packages/*"],
          scripts: { dev: "vite" },
          dependencies: { react: "^19.0.0" },
          devDependencies: { vite: "^8.0.0" },
        }),
        [`${R}/index.html`]: "",
        [`${R}/vite.config.ts`]: "",
        [`${R}/packages/ui/package.json`]: lib("@acme/ui"),
      });
      expect(await pickApp({ cwd: R, fs, file, out })).toMatchObject({ dir: R, how: "cwd" });
      expect(await pickApp({ cwd: `${R}/packages/ui`, fs, file, out })).toMatchObject({ dir: R, how: "only" });
    });

    it("apps in folders no workspace names: the list, or the only one", () => {
      const fs = memFs({
        [`${R}/.git/HEAD`]: "",
        [`${R}/package.json`]: json({ name: "monorepo", scripts: { prepare: "husky" } }),
        [`${R}/apps/web/package.json`]: reactApp("web"),
        [`${R}/apps/admin/package.json`]: reactApp("admin"),
      });
      const resolved = resolveApp({ cwd: R, fs, file });
      expect(resolved.kind === "choose" && resolved.apps.map((a) => a.path)).toEqual(["apps/admin", "apps/web"]);
      const beside = memFs({ [`${R}/.git/HEAD`]: "", [`${R}/backend/main.py`]: "", [`${R}/frontend/package.json`]: reactApp("frontend") });
      expect(resolveApp({ cwd: R, fs: beside, file })).toMatchObject({ kind: "dir", dir: `${R}/frontend`, how: "only" });
    });

    it("a package Inspa can't place is not offered beside an app it can open", () => {
      const fs = memFs({
        [`${R}/.git/HEAD`]: "",
        [`${R}/package.json`]: json({ workspaces: ["frontend", "packages/*"] }),
        [`${R}/frontend/package.json`]: reactApp("frontend"),
        [`${R}/packages/emails/package.json`]: json({ name: "emails", scripts: { dev: "email dev" }, dependencies: { react: "^19" } }),
      });
      expect(resolveApp({ cwd: R, fs, file })).toMatchObject({ kind: "dir", dir: `${R}/frontend` });
    });

    it("an Nx integrated root (react and vite in the root package.json, apps with project.json): the list", async () => {
      const project = (name: string) => json({ name, projectType: "application", targets: { serve: { executor: "@nx/vite:dev-server" } } });
      const fs = memFs({
        [`${R}/.git/HEAD`]: "",
        [`${R}/nx.json`]: "{}",
        [`${R}/package.json`]: json({
          name: "org",
          dependencies: { react: "^19.0.0" },
          devDependencies: { vite: "^6.0.0", nx: "^20.0.0", "@nx/vite": "^20.0.0" },
        }),
        [`${R}/apps/shop/project.json`]: project("shop"),
        [`${R}/apps/shop/vite.config.ts`]: "",
        [`${R}/apps/shop/index.html`]: "",
        [`${R}/apps/portal/project.json`]: project("portal"),
        [`${R}/apps/portal/vite.config.ts`]: "",
        [`${R}/apps/portal/index.html`]: "",
      });
      const resolved = resolveApp({ cwd: R, fs, file });
      expect(resolved.kind === "choose" && resolved.apps.map((a) => a.name).sort()).toEqual(["portal", "shop"]);
      const picked = await pickApp({ cwd: R, app: "shop", fs, file, out });
      expect(picked).toMatchObject({ dir: `${R}/apps/shop`, how: "flag" });
      // What the CLI starts it with: the Nx target, at the root.
      expect(picked.app).toMatchObject({ dev: { source: "nx-target", name: "serve" }, devCwd: R });
      expect(picked.app?.devCommand).toMatch(/nx run shop:serve$/);
    });
  });

  it("parseArgs takes --app for the default command and doctor only (#1444)", () => {
    expect(parseArgs(["--app", "web"]).app).toBe("web");
    expect(parseArgs(["--app=apps/web", "--no-open"]).app).toBe("apps/web");
    expect(() => parseArgs(["--app"])).toThrow(UsageError);
    expect(parseArgs(["doctor", "--app", "web"]).app).toBe("web");
    expect(() => parseArgs(["init", "--app", "web"])).toThrow(/--app doesn't apply to `inspa init`/);
  });
});
