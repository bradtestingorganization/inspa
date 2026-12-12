/** Try it on a sample app (#1640): where the template is, and the person's own copy of it. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DESKTOP_SAMPLE_ENV, ensureSampleCopy, existingCopy, findSample, repoTemplate, SAMPLE_MARKER, samplePackageJson } from "./sample.js";

let tmp = "";
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-sample-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, string>>;

/** A template shaped like examples/ledgerly, with the folders a used checkout has (installed, built, opened). */
function template(dir = path.join(tmp, "template")): string {
  write(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "ledgerly",
      private: true,
      type: "module",
      scripts: {
        predev: "node scripts/build-plugin.mjs",
        dev: "vite",
        prebuild: "node scripts/build-plugin.mjs",
        build: "vite build",
        pretypecheck: "node scripts/build-plugin.mjs",
        typecheck: "tsc",
        pretest: "echo keep",
      },
      dependencies: { react: "^19.2.0" },
      devDependencies: { "@inspa/vite-plugin": "*", vite: "^8.0.0" },
    }),
  );
  write(path.join(dir, ".gitignore"), "node_modules/\ndist/\n");
  write(path.join(dir, "vite.config.ts"), "export default {};\n");
  write(path.join(dir, "src", "main.tsx"), "export {};\n");
  write(path.join(dir, "src", "data", "invoices.ts"), "export const invoices = [];\n");
  write(path.join(dir, "scripts", "build-plugin.mjs"), "// builds the repo's plugin\n");
  write(path.join(dir, "scripts", "build-plugin.test.ts"), "// tests it\n");
  write(path.join(dir, "scripts", "tokens-json.mjs"), "// kept\n");
  write(path.join(dir, "node_modules", "react", "index.js"), "module.exports = {};\n");
  write(path.join(dir, "node_modules", ".cache", "tsc", "ledgerly.tsbuildinfo"), "{}\n");
  write(path.join(dir, ".inspa", "workspace.json"), "{}\n");
  write(path.join(dir, "dist", "index.html"), "<!doctype html>\n");
  write(path.join(dir, "ledgerly.tsbuildinfo"), "{}\n");
  return dir;
}

/** A desktop bundle's `sample/` folder (apps/desktop/scripts/sample.mjs): sample.json beside the template. */
function desktopSample(): string {
  const root = path.join(tmp, "resources", "sample");
  template(path.join(root, "ledgerly"));
  write(path.join(root, "sample.json"), JSON.stringify({ name: "Ledgerly", template: "ledgerly", setup: "setup.mjs" }));
  return root;
}

describe("findSample", () => {
  it("is null when there is no template on this computer", () => {
    expect(findSample({ env: {}, repo: null })).toBeNull();
    expect(findSample({ env: {}, repo: path.join(tmp, "nowhere") })).toBeNull();
    expect(findSample({ env: { [DESKTOP_SAMPLE_ENV]: path.join(tmp, "nowhere") }, repo: null })).toBeNull();
  });

  it("finds examples/ledgerly from the monorepo, and nothing for a CLI that is not in one", () => {
    const repo = repoTemplate();
    expect(repo && existsSync(path.join(repo, "vite.config.ts"))).toBeTruthy();
    expect(path.basename(repo!)).toBe("ledgerly");
    expect(findSample({ env: {} })).toEqual({ name: "Ledgerly", dir: repo });
    // The published package: <app>/node_modules/inspa, with no examples/ beside it.
    expect(repoTemplate(path.join(tmp, "node_modules", "inspa"))).toBeUndefined();
  });

  it("prefers the desktop bundle's template, named by its sample.json", () => {
    const root = desktopSample();
    expect(findSample({ env: { [DESKTOP_SAMPLE_ENV]: root }, repo: template() })).toEqual({ name: "Ledgerly", dir: path.join(root, "ledgerly") });
  });

  it("ignores a sample.json whose template points outside its folder", () => {
    const root = desktopSample();
    template(path.join(tmp, "elsewhere"));
    write(path.join(root, "sample.json"), JSON.stringify({ name: "Ledgerly", template: "../../elsewhere" }));
    expect(findSample({ env: { [DESKTOP_SAMPLE_ENV]: root }, repo: null })).toBeNull();
  });
});

describe("samplePackageJson", () => {
  it("pins the plugin to this inspa and drops only the hooks that build it from the repo", () => {
    const pkg = readJson(path.join(template(), "package.json"));
    const out = samplePackageJson(pkg, "^0.2.0") as Record<string, Record<string, string>>;
    expect(out.devDependencies!["@inspa/vite-plugin"]).toBe("^0.2.0");
    expect(Object.keys(out.scripts!)).toEqual(["dev", "build", "typecheck", "pretest"]);
    // The desktop template has no plugin listed (its setup.mjs copied it in): the copy lists it, so install gets it.
    expect(
      (samplePackageJson({ name: "ledgerly", dependencies: { react: "19.3.1" } }, "^0.2.0").devDependencies as Record<string, string>)["@inspa/vite-plugin"],
    ).toBe("^0.2.0");
  });
});

describe("ensureSampleCopy", () => {
  const projects = () => path.join(tmp, "Inspa");

  it("copies once into the projects folder and answers the same folder after", () => {
    const t = { name: "Ledgerly", dir: template() };
    const first = ensureSampleCopy(t, projects(), "^0.2.0");
    expect(first).toEqual({ path: path.join(projects(), "ledgerly"), name: "Ledgerly", created: true });
    const head = git(first.path, "rev-parse", "HEAD");
    const born = statSync(path.join(first.path, "package.json")).mtimeMs;
    write(path.join(first.path, "src", "mine.tsx"), "// the person's own edit\n");
    const second = ensureSampleCopy(t, projects(), "^0.2.0");
    expect(second).toEqual({ ...first, created: false });
    expect(git(first.path, "rev-parse", "HEAD")).toBe(head);
    expect(statSync(path.join(first.path, "package.json")).mtimeMs).toBe(born);
    expect(existsSync(path.join(first.path, "src", "mine.tsx"))).toBe(true);
    // One copy, and no half-made folder left beside it.
    expect(readdirSync(projects())).toEqual(["ledgerly"]);
  });

  it("leaves out installed packages, inspa's scratch folder, build output and the repo-only plugin build", () => {
    const copy = ensureSampleCopy({ name: "Ledgerly", dir: template() }, projects(), "^0.2.0").path;
    for (const gone of ["node_modules", ".inspa", "dist", "ledgerly.tsbuildinfo", "scripts/build-plugin.mjs", "scripts/build-plugin.test.ts"]) {
      expect(existsSync(path.join(copy, gone)), gone).toBe(false);
    }
    for (const kept of ["vite.config.ts", "src/main.tsx", "src/data/invoices.ts", "scripts/tokens-json.mjs", ".gitignore"]) {
      expect(existsSync(path.join(copy, kept)), kept).toBe(true);
    }
    const pkg = readJson(path.join(copy, "package.json"));
    expect(pkg.devDependencies!["@inspa/vite-plugin"]).toBe("^0.2.0");
    expect(pkg.scripts!.predev).toBeUndefined();
  });

  it("is a git repo with one commit and nothing left uncommitted", () => {
    const copy = ensureSampleCopy({ name: "Ledgerly", dir: template() }, projects(), "^0.2.0").path;
    expect(git(copy, "rev-list", "--count", "HEAD")).toBe("1");
    expect(git(copy, "branch", "--show-current")).toBe("main");
    expect(git(copy, "status", "--porcelain")).toBe("");
    expect(git(copy, "log", "-1", "--format=%s")).toBe("Start Ledgerly with inspa");
    expect(existsSync(path.join(copy, ".git", SAMPLE_MARKER))).toBe(true);
  });

  it("makes ledgerly-2 beside a folder named ledgerly that is not the sample, and finds it again", () => {
    write(path.join(projects(), "ledgerly", "notes.txt"), "someone else's\n");
    const t = { name: "Ledgerly", dir: template() };
    const made = ensureSampleCopy(t, projects(), "^0.2.0");
    expect(made.path).toBe(path.join(projects(), "ledgerly-2"));
    expect(existingCopy(projects(), "Ledgerly")).toBe(made.path);
    expect(ensureSampleCopy(t, projects(), "^0.2.0")).toEqual({ ...made, created: false });
  });

  it("makes a new copy when the old one was deleted", () => {
    const t = { name: "Ledgerly", dir: template() };
    const made = ensureSampleCopy(t, projects(), "^0.2.0");
    rmSync(made.path, { recursive: true, force: true });
    expect(ensureSampleCopy(t, projects(), "^0.2.0")).toEqual({ ...made, created: true });
  });

  it("copies the desktop bundle's template, adding a .gitignore when it ships none", () => {
    const root = desktopSample();
    rmSync(path.join(root, "ledgerly", ".gitignore"));
    const found = findSample({ env: { [DESKTOP_SAMPLE_ENV]: root }, repo: null })!;
    const copy = ensureSampleCopy(found, projects(), "^0.2.0").path;
    expect(readFileSync(path.join(copy, ".gitignore"), "utf8")).toContain("node_modules/");
    expect(existsSync(path.join(copy, "node_modules"))).toBe(false);
    expect(existsSync(path.join(root, "ledgerly", "node_modules"))).toBe(true); // the template is never changed
  });

  it("copies the real examples/ledgerly into a project that needs nothing from the repo", () => {
    const copy = ensureSampleCopy({ name: "Ledgerly", dir: repoTemplate()! }, projects(), "^0.2.0").path;
    expect(existsSync(path.join(copy, "node_modules"))).toBe(false);
    expect(existsSync(path.join(copy, "src", "App.tsx"))).toBe(true);
    expect(git(copy, "rev-list", "--count", "HEAD")).toBe("1");
    const pkg = readFileSync(path.join(copy, "package.json"), "utf8");
    expect(pkg).not.toContain("build-plugin");
    expect(pkg).not.toContain('"*"');
  });
});
