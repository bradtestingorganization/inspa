/**
 * An app that keeps its page in the address's `#` (`/#/contacts`): React Router's hash router, and react-admin, which uses
 * one unless told otherwise. Everywhere in Inspa its pages are `/contacts`: the app is given its start page for any of
 * them, a script puts the page behind the `#` before the app looks, and the overlay says the address back the short way.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { appFolders } from "../stand-in/index.js";
import { codeFiles } from "../stand-in/settings.js";

const known = new Map<string, boolean>();
export function hashRouted(root: string): boolean {
  const had = known.get(root);
  if (had !== undefined) return had;
  let pack = "";
  try {
    pack = readFileSync(path.join(root, "package.json"), "utf8");
  } catch {
    // Not a package.
  }
  let is = false;
  if (/"(?:react-router(?:-dom)?|history|react-admin|ra-core|vue-router|wouter|@tanstack\/react-router)"\s*:/.test(pack)) {
    const admin = /"(?:react-admin|ra-core)"\s*:/.test(pack);
    let browser = false;
    const folders = appFolders(root);
    for (const file of codeFiles(folders.length > 1 ? folders.slice(0, -1) : folders)) {
      const code = readFileSync(file, "utf8");
      if (/\b(?:createHashRouter|createHashHistory|createWebHashHistory)\s*\(|<HashRouter\b|\buseHashLocation\b/.test(code)) is = true;
      if (/\b(?:createBrowserRouter|createBrowserHistory)\s*\(|<BrowserRouter\b/.test(code)) browser = true;
    }
    is = !browser && (is || admin);
  }
  known.set(root, is);
  return is;
}

/** Runs before the app's own code. The question part stays in front: Inspa's own words to the page are in it. */
export const HASH_SCRIPT = `try {
  window.__INSPA_HASH__ = true;
  if (!location.hash.startsWith("#/") && !/\\.\\w+$/.test(location.pathname)) history.replaceState(history.state, "", "/" + location.search + "#" + location.pathname);
} catch {}
`;
