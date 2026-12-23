/** File names as a bundler recorded them → the project-relative POSIX paths the stamps use (#1419). */

const toPosix = (p: string) => p.replace(/\\/g, "/");
/** `C:/x` and `c:/x` are the same folder. */
const lowerDrive = (p: string) => (/^[A-Za-z]:\//.test(p) ? p[0]!.toLowerCase() + p.slice(1) : p);
const isAbsolute = (p: string) => p.startsWith("/") || /^[A-Za-z]:\//.test(p);

function fromFileUrl(url: string): string {
  try {
    const path = decodeURIComponent(new URL(url).pathname);
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
  } catch {
    return url;
  }
}

/**
 * A source as a dev server names it (`http://localhost:5173/src/A.tsx`, what a source map's
 * relative `sources` resolve to on Vite) as a path: the server serves the project root at `/`,
 * and a file outside it under `/@fs/<absolute path>`. A source map may also name the absolute
 * path itself, which resolves to `http://host/<absolute path>`.
 */
function fromServerUrl(url: string, base: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  if (path.startsWith("/@fs/")) {
    const rest = path.slice("/@fs/".length);
    return lowerDrive(/^[A-Za-z]:\//.test(rest) ? rest : `/${rest}`);
  }
  if (path.startsWith(`${base}/`)) return path;
  const drive = lowerDrive(path.slice(1));
  if (drive.startsWith(`${base}/`)) return drive;
  return path.replace(/^\/+/, "");
}

/**
 * `fileName` (absolute, any slashes, maybe a `file://` URL, a dev server's `http://` URL, or with
 * a `?query`) as a POSIX path relative to `root`. Null when it is outside `root` or inside a
 * `node_modules` folder: those are not files the user edits, so they get no stamp.
 */
export function relativeToRoot(fileName: string, root: string): string | null {
  const at = locate(fileName, root);
  return at && at.inside ? at.path : null;
}

/**
 * In a design, Turbopack's root is the person's own project, above the design (packages/cli/src/next-root.ts):
 * `.inspa/worktrees/designs/new-design/app/page.tsx` is the design's `app/page.tsx`.
 */
function withoutDesignFolder(file: string, base: string): string {
  const parts = base.split("/");
  for (let i = 0; i < parts.length; i++) {
    const tail = parts.slice(i).join("/");
    if (!tail.includes(".inspa/worktrees/")) return file;
    if (file.startsWith(`${tail}/`)) return file.slice(tail.length + 1);
  }
  return file;
}

/** `fileName` as a path: relative to `root` when it is under it (`inside`), else absolute, or as written when it was relative. */
function locate(fileName: string, root: string): { path: string; inside: boolean } | null {
  if (!fileName || !root) return null;
  let file = fileName.split("?")[0]!;
  if (file.startsWith("file://")) file = fromFileUrl(file);
  // Turbopack names files from its root as `[project]/src/A.tsx` (#1530). That root is the folder
  // Next runs in unless the app is in a workspace; a file named from another root is not found there,
  // or has another text, and the version check (../versions.ts) then gives it no location.
  const project = file.startsWith("[project]/");
  if (project) file = file.slice("[project]/".length);
  file = lowerDrive(toPosix(file));
  const base = lowerDrive(toPosix(root)).replace(/\/+$/, "");
  if (project) file = withoutDesignFolder(file, base);
  if (/^https?:\/\//i.test(file)) {
    const served = fromServerUrl(file, base);
    if (served === null) return null;
    file = served;
  }

  let rel: string;
  if (isAbsolute(file)) {
    if (!file.startsWith(`${base}/`)) return { path: file, inside: false };
    rel = file.slice(base.length + 1);
  } else {
    // Some transforms record the path relative to the project root already.
    rel = file.replace(/^(\.\/)+/, "");
  }
  const parts = rel.split("/");
  if (!rel || parts.includes("")) return null;
  if (parts.includes("..") || parts.includes("node_modules")) return { path: isAbsolute(file) ? file : rel, inside: false };
  return { path: rel, inside: true };
}

/** Where a file that is not one of the project's own is (#1611): an installed package, or a file outside the project folder. */
export type OutsideFile = { from: "package"; name: string } | { from: "outside"; path: string };

/**
 * What `fileName` is when `relativeToRoot` has no path for it: the package it belongs to when it is
 * in a `node_modules` folder, else its path from the project root (`../../packages/ui/src/Button.tsx`).
 * Null for a file of the project, and for a name that cannot be read.
 */
export function outsideFile(fileName: string, root: string): OutsideFile | null {
  const at = locate(fileName, root);
  if (!at || at.inside) return null;
  const parts = at.path.split("/");
  const modules = parts.lastIndexOf("node_modules");
  if (modules >= 0) {
    const first = parts[modules + 1] ?? "";
    const name = first.startsWith("@") && parts[modules + 2] ? `${first}/${parts[modules + 2]}` : first;
    if (name && !name.startsWith(".")) return { from: "package", name };
    // Vite's pre-bundled dependencies: `node_modules/.vite/deps/some-ui.js`.
    const bundled =
      first === ".vite" && parts[modules + 2] === "deps"
        ? parts
            .slice(modules + 3)
            .join("/")
            .replace(/\.[cm]?js$/, "")
        : "";
    if (bundled) return { from: "package", name: bundled };
  }
  if (!isAbsolute(at.path)) return { from: "outside", path: at.path };
  // The path from the project root, by the folders the two have in common.
  const base = lowerDrive(toPosix(root)).replace(/\/+$/, "").split("/");
  let same = 0;
  while (same < base.length && same < parts.length - 1 && base[same] === parts[same]) same++;
  if (same <= 1 && base.length > 2) return { from: "outside", path: at.path }; // nothing in common but the drive
  return { from: "outside", path: [...base.slice(same).map(() => ".."), ...parts.slice(same)].join("/") };
}

/** `src/billing/InvoiceTable.tsx` → `InvoiceTable`: the build plugin's name for JSX outside any named function. */
export function fileBaseName(file: string): string {
  return (file.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
}
