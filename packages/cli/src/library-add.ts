/**
 * Adding a well-known library to a project: exactly what its own documentation asks for, and nothing that changes a
 * page that is there already. The parts of a library that restyle the whole app (its reset, its base styles) are left
 * out or go round new screens only (core `DESIGN_LIBRARIES` `setup`), which is what agents are told.
 *
 * Everything written is put back when a step fails, so a project is never left half set up.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type DesignLibrary, libraryById, readLibrarySettings, resolveDraftImport, shadcnFolder, writeLibrarySettings } from "@inspa/core";
import { runInstall } from "./launcher/install.js";
import { type DetectedPackageManager, detectPackageManager, ensurePackageManager, MANAGER_NAMES, spawnLines } from "./launcher/package-manager.js";

/** What shadcn/ui's documentation installs before its parts are copied in, and what the `base-nova` style they come in is built on. */
const SHADCN_PACKAGES = ["@base-ui/react", "shadcn", "class-variance-authority", "cn", "lucide-react", "tw-animate-css"];
/** The parts copied in to start with; the rest are one `shadcn add` away. */
const SHADCN_PARTS = ["button", "card", "input", "label", "badge", "dialog", "select", "table", "tabs"];

export class LibraryAddError extends Error {}

/** Runs a package manager or a project's own command in `cwd`; resolves with why it failed, or null. */
export type Runner = (
  cmd: { pm: DetectedPackageManager; packages: string[]; cwd: string } | { bin: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv },
) => Promise<string | null>;

export const runTool: Runner = async (cmd) => {
  if ("bin" in cmd) {
    const last: string[] = [];
    const done = await spawnLines(cmd.bin, cmd.args, {
      cwd: cmd.cwd,
      ...(cmd.env ? { env: cmd.env } : {}),
      timeoutMs: 5 * 60_000,
      onLine: (l) => void (l.trim() && last.push(l.trim())),
    }).done;
    return done.code === 0 ? null : (done.spawnError?.message ?? (last.slice(-2).join(" ") || "It stopped before it was done."));
  }
  const tool = await ensurePackageManager(cmd.pm.name, { version: cmd.pm.version, cwd: cmd.pm.root });
  if (!tool.ok) return `${MANAGER_NAMES[cmd.pm.name]} isn't on this computer and couldn't be fetched.`;
  const args = [cmd.pm.name === "npm" || !cmd.packages.length ? "install" : "add", ...cmd.packages];
  const result = await runInstall({ dir: cmd.cwd, pm: cmd.pm.name, bin: tool.bin, env: tool.env, args }).result;
  return result.ok ? null : `${result.cause.what} ${result.cause.fix}`;
};

/** Installs what `root`'s package.json lists, after a change to it landed; resolves with why it failed, or null. */
export async function installPackages(root: string, install: Runner = runTool): Promise<string | null> {
  const why = await install({ pm: detectPackageManager(root), packages: [], cwd: root });
  if (!why) restartBundler(root);
  return why;
}

/**
 * The running app still knows the packages where they were (a design shares its project's until its first install), so a
 * page would load two Reacts. Vite and Next restart, on the same address, when their config file is touched.
 * shortcut: an app without a config file, or on another bundler, needs Restart app; use the app control for those.
 */
function restartBundler(root: string): void {
  rmSync(path.join(root, "node_modules/.vite"), { recursive: true, force: true });
  const now = new Date();
  for (const f of readdirSync(root)) if (/^(vite|next)\.config\.[cm]?[jt]s$/.test(f)) utimesSync(path.join(root, f), now, now);
}

const readJson = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

/** React 18 and older need Material UI's `react-is` pinned to the same version (its installation page). */
function reactIs(root: string, lib: DesignLibrary): string | null {
  if (lib.id !== "mui") return null;
  const deps = readJson(path.join(root, "package.json")).dependencies as Record<string, string> | undefined;
  const range = deps?.react ?? "";
  const major = Number(/\d+/.exec(range)?.[0] ?? 19);
  return major < 19 ? range : null;
}

/** The stylesheet that loads Tailwind: where shadcn/ui's colors go. */
export function tailwindCss(root: string): string | null {
  const look = (dir: string, depth: number): string | null => {
    let entries;
    try {
      entries = readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries) {
      const rel = path.posix.join(dir, e.name);
      if (e.isFile() && e.name.endsWith(".css") && /@import\s+["']tailwindcss/.test(readFileSync(path.join(root, rel), "utf8"))) return rel;
    }
    for (const e of entries) {
      if (!e.isDirectory() || depth > 4 || e.name === "node_modules" || e.name.startsWith(".") || e.name === "dist") continue;
      const hit = look(path.posix.join(dir, e.name), depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  return look("", 0);
}

/** The colors and corners shadcn/ui's parts are drawn with, as its manual installation lists them: [name, light, dark]. */
const SHADCN_COLORS: ReadonlyArray<readonly [string, string, string]> = [
  ["background", "oklch(1 0 0)", "oklch(0.145 0 0)"],
  ["foreground", "oklch(0.145 0 0)", "oklch(0.985 0 0)"],
  ["card", "oklch(1 0 0)", "oklch(0.205 0 0)"],
  ["card-foreground", "oklch(0.145 0 0)", "oklch(0.985 0 0)"],
  ["popover", "oklch(1 0 0)", "oklch(0.205 0 0)"],
  ["popover-foreground", "oklch(0.145 0 0)", "oklch(0.985 0 0)"],
  ["primary", "oklch(0.205 0 0)", "oklch(0.922 0 0)"],
  ["primary-foreground", "oklch(0.985 0 0)", "oklch(0.205 0 0)"],
  ["secondary", "oklch(0.97 0 0)", "oklch(0.269 0 0)"],
  ["secondary-foreground", "oklch(0.205 0 0)", "oklch(0.985 0 0)"],
  ["muted", "oklch(0.97 0 0)", "oklch(0.269 0 0)"],
  ["muted-foreground", "oklch(0.556 0 0)", "oklch(0.708 0 0)"],
  ["accent", "oklch(0.97 0 0)", "oklch(0.269 0 0)"],
  ["accent-foreground", "oklch(0.205 0 0)", "oklch(0.985 0 0)"],
  ["destructive", "oklch(0.577 0.245 27.325)", "oklch(0.704 0.191 22.216)"],
  ["border", "oklch(0.922 0 0)", "oklch(1 0 0 / 10%)"],
  ["input", "oklch(0.922 0 0)", "oklch(1 0 0 / 15%)"],
  ["ring", "oklch(0.708 0 0)", "oklch(0.556 0 0)"],
];

/**
 * The stylesheet with what shadcn/ui's parts need. A name the project defines already keeps the project's value, so the
 * parts take its colors. The base layer and the `dark` variant of the documentation are left out: both would change
 * pages that are there already.
 */
export function withShadcnStyles(css: string): string {
  const defined = (name: string) => new RegExp(`(^|[\\s{;])--${name}\\s*:`).test(css);
  const add = SHADCN_COLORS.filter(([n]) => !defined(n) && !defined(`color-${n}`));
  const theme = SHADCN_COLORS.filter(([n]) => !defined(`color-${n}`)).map(([n]) => `  --color-${n}: var(--${n});`);
  const imports = ["tw-animate-css", "shadcn/tailwind.css"].filter((i) => !css.includes(`"${i}"`) && !css.includes(`'${i}'`)).map((i) => `@import "${i}";`);
  const at = [...css.matchAll(/^@import[^;]+;[^\S\n]*$/gm)].pop();
  const head = at ? css.slice(0, at.index + at[0].length) : "";
  const block = [
    "",
    "/* shadcn/ui: the colors its parts are drawn with. */",
    ...(theme.length ? ["@theme inline {", ...theme, "}", ""] : []),
    ":root {",
    ...(defined("radius") ? [] : ["  --radius: 0.625rem;"]),
    ...add.map(([n, light]) => `  --${n}: ${light};`),
    "}",
    "",
    ".dark {",
    ...add.map(([n, , dark]) => `  --${n}: ${dark};`),
    "}",
    "",
  ];
  return `${head}${imports.length ? `\n${imports.join("\n")}` : ""}${css.slice(head.length).trimEnd()}\n${block.join("\n")}`;
}

/** What adding it does here, one plain line each, before anything is done. */
export function addPlan(root: string, lib: DesignLibrary): string[] {
  const pm = MANAGER_NAMES[detectPackageManager(root).name];
  if (lib.id === "shadcn") {
    return [
      `Copies ${SHADCN_PARTS.length} parts into src/components/ui`,
      `Installs what they need with ${pm}`,
      `Adds its colors to ${tailwindCss(root) ?? "your stylesheet"}, next to yours`,
      "Pages you already have stay as they are",
    ];
  }
  return [`Installs ${lib.packages.join(", ")} with ${pm}`, "New screens and prototypes are built with it", "Pages you already have stay as they are"];
}

/** Copies more of shadcn/ui's parts in with its own tool, which installs what they need. Resolves with the files that are new. */
export async function addParts(root: string, names: readonly string[], runner: Runner = runTool): Promise<string[]> {
  const folder = shadcnFolder(root);
  if (!folder) throw new LibraryAddError("This project has no shadcn/ui yet. Add the library first.");
  const pm = detectPackageManager(root);
  const own = [path.join(root, "package.json"), path.join(root, "components.json"), ...(pm.lockfile ? [pm.lockfile] : []), ...sheetsOf(root)];
  const before = new Map(own.filter(existsSync).map((f) => [f, readFileSync(f)]));
  // The tool stops to ask when a part it builds on was changed here, so it may write over them, and they are put back.
  const list = () => sharedFiles(root, folder);
  const had = new Map(list().map((f) => [f, readFileSync(path.join(root, f))]));
  const npm = await ensurePackageManager("npm", { cwd: root });
  const tool = await ensurePackageManager(pm.name, { version: pm.version, cwd: pm.root });
  const why =
    npm.ok && tool.ok
      ? await runner({
          bin: npm.bin,
          args: ["exec", "--yes", "--", "shadcn@latest", "add", ...names, "--yes", "--overwrite"],
          cwd: root,
          env: { ...process.env, ...tool.env },
        })
      : `${MANAGER_NAMES[npm.ok ? pm.name : "npm"]} isn't on this computer and couldn't be fetched.`;
  const added = list().filter((f) => !had.has(f));
  for (const [f, was] of had) if (!was.equals(readFileSync(path.join(root, f)))) writeFileSync(path.join(root, f), was);
  if (why || !added.length) {
    for (const [file, was] of before) writeFileSync(file, was);
    for (const f of added) rmSync(path.join(root, f), { force: true });
    throw new LibraryAddError(`Couldn't add ${names.join(", ")}. ${why ?? "Its tool added nothing."} Nothing was changed.`);
  }
  restartBundler(root);
  return [...added, "package.json"];
}

/** The files shadcn/ui's tool may write: its parts, and the helpers and hooks they share. */
function sharedFiles(root: string, folder: string): string[] {
  const { aliases = {} } = readJson(path.join(root, "components.json")) as { aliases?: Record<string, string> };
  const dirs = [aliases.lib, aliases.hooks]
    .map((a) => a && resolveDraftImport(root, a, root))
    .map((d) => d && path.relative(root, d).split(path.sep).join("/"));
  return [...new Set([folder, ...dirs])].flatMap((dir) => {
    if (!dir || dir.startsWith("..") || !existsSync(path.join(root, dir)) || !statSync(path.join(root, dir)).isDirectory()) return [];
    return readdirSync(path.join(root, dir))
      .filter((f) => /\.[jt]sx?$/.test(f))
      .map((f) => `${dir}/${f}`);
  });
}

/** The stylesheet shadcn/ui's tool adds colors to. */
function sheetsOf(root: string): string[] {
  const css = tailwindCss(root);
  return css ? [path.join(root, css)] : [];
}

/** Adds the library and makes it what new screens use. Throws {@link LibraryAddError} with nothing changed. */
export async function addLibrary(root: string, id: string, runner: Runner = runTool): Promise<{ name: string }> {
  const lib = libraryById(id);
  if (!lib) throw new LibraryAddError("That library isn't one Inspa can add.");
  const pm = detectPackageManager(root);
  const manifest = path.join(root, "package.json");
  // Every file this may write, as it is now (null: not there), to put back when a step fails.
  const before = new Map<string, Buffer | null>();
  const keep = (file: string) => void (before.has(file) || before.set(file, existsSync(file) ? readFileSync(file) : null));
  const write = (file: string, text: string) => {
    keep(file);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  keep(manifest);
  if (pm.lockfile) keep(pm.lockfile);
  const ok = (why: string | null) => {
    if (why) throw new LibraryAddError(`Couldn't add ${lib.name}. ${why} Nothing was changed.`);
  };
  try {
    if (lib.id === "shadcn") {
      const css = tailwindCss(root);
      if (!css) throw new LibraryAddError("shadcn/ui needs the stylesheet that loads Tailwind, and this project has none. Nothing was changed.");
      const src = existsSync(path.join(root, "src")) ? "src/" : "";
      // The project's own `@/` when it has one, else the aliases package.json gives (both are in shadcn/ui's guide).
      const at = resolveDraftImport(root, "@/components", root);
      const alias = at && path.resolve(at) === path.resolve(root, `${src}components`) ? "@/" : "#";
      ok(await runner({ pm, packages: SHADCN_PACKAGES, cwd: root }));
      if (alias === "#") {
        const pkg = readJson(manifest);
        const imports = { "#components/*": `./${src}components/*.tsx`, "#lib/*": `./${src}lib/*.ts`, "#hooks/*": `./${src}hooks/*.ts` };
        write(manifest, `${JSON.stringify({ ...pkg, imports: { ...imports, ...(pkg.imports as object | undefined) } }, null, 2)}\n`);
      }
      const utils = path.join(root, `${src}lib/utils.ts`);
      if (!existsSync(utils)) write(utils, 'export { cn } from "cn";\n');
      const sheet = path.join(root, css);
      write(sheet, withShadcnStyles(readFileSync(sheet, "utf8")));
      const names = { components: "components", utils: "lib/utils", ui: "components/ui", lib: "lib", hooks: "hooks" };
      const config = {
        $schema: "https://ui.shadcn.com/schema.json",
        style: "base-nova",
        rsc: false,
        tsx: true,
        tailwind: { config: "", css, baseColor: "neutral", cssVariables: true, prefix: "" },
        aliases: Object.fromEntries(Object.entries(names).map(([k, v]) => [k, `${alias}${v}`])),
        iconLibrary: "lucide",
      };
      write(path.join(root, "components.json"), `${JSON.stringify(config, null, 2)}\n`);
      const ui = path.join(root, `${src}components/ui`);
      const parts = SHADCN_PARTS.filter((p) => !existsSync(path.join(ui, `${p}.tsx`)));
      for (const p of parts) keep(path.join(ui, `${p}.tsx`));
      const bin = path.join(root, "node_modules/.bin", process.platform === "win32" ? "shadcn.cmd" : "shadcn");
      if (parts.length) ok(await runner({ bin, args: ["add", ...parts, "--yes"], cwd: root }));
    } else {
      const react = reactIs(root, lib);
      if (react) {
        const pkg = readJson(manifest);
        // npm and Bun read `overrides`; pnpm and Yarn read `resolutions`.
        const field = pm.name === "npm" || pm.name === "bun" ? "overrides" : "resolutions";
        write(manifest, `${JSON.stringify({ ...pkg, [field]: { ...(pkg[field] as object | undefined), "react-is": react } }, null, 2)}\n`);
      }
      ok(await runner({ pm, packages: [...lib.packages], cwd: root }));
    }
    writeLibrarySettings(root, { ...readLibrarySettings(root), newScreens: lib.id });
    restartBundler(root);
    return { name: lib.name };
  } catch (e) {
    for (const [file, was] of before) {
      if (was) writeFileSync(file, was);
      else rmSync(file, { force: true });
    }
    throw e;
  }
}
