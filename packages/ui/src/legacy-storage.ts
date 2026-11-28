// The product was called Inplace until #1641, then Inseam (#1674), and is Inspa since #1797. Its UI keeps a (inspa-rename: keep)
// few preferences in localStorage / sessionStorage under keys that start with the product name
// (`inplace:breakpoints`, `inplace.canvas.outline`, ...); they are now `inspa:...`. Read old, write new: on
// boot each old key is copied to its new name when the new one is unset, then removed. The UI runs on the
// same localhost origin as before, so the preferences carry over. tools/rename-product.mjs leaves its
// Inplace names (and lines marked `inspa-rename: keep`) alone.

/** Earlier names, newest first: a newer name's value wins when a browser has both. */
const OLDS = ["inseam", "inplace"]; // inspa-rename: keep
const NEW = "inspa";

/** Copy every `inseam:`/`inplace:` (or `.`, `-`) key in `store` to its `inspa` name. Returns the keys moved. (inspa-rename: keep) */
export function migrateLegacyStorage(store: Storage | undefined): string[] {
  if (!store) return [];
  const moved: string[] = [];
  try {
    const keys: Array<[string, string]> = [];
    for (const old of OLDS) {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && k.startsWith(old) && /[:.-]/.test(k.charAt(old.length))) keys.push([k, old]);
      }
    }
    for (const [k, old] of keys) {
      const next = NEW + k.slice(old.length);
      const value = store.getItem(k);
      if (value !== null && store.getItem(next) === null) store.setItem(next, value);
      store.removeItem(k);
      moved.push(k);
    }
  } catch {
    /* storage blocked or full: the preferences start fresh */
  }
  return moved;
}

/** Both stores of this window. Safe where storage is unavailable. */
export function migrateLegacyBrowserStorage(): void {
  const get = (name: "localStorage" | "sessionStorage") => {
    try {
      return window[name];
    } catch {
      return undefined;
    }
  };
  migrateLegacyStorage(get("localStorage"));
  migrateLegacyStorage(get("sessionStorage"));
}
