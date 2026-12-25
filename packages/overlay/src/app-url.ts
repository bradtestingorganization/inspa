/** Where the app says it is. One that keeps its page behind the address's `#` (`/#/contacts`, proxy/hash-routes.ts) is at `/contacts`. */
export function appHref(win: Window): string {
  const l = win.location;
  if (!l) return "";
  if (!(win as { __INSPA_HASH__?: boolean }).__INSPA_HASH__ || !l.hash.startsWith("#/")) return String(l.href);
  return `${l.origin}${l.hash.slice(1)}`;
}
/** The same the other way: what to put in the address to go to `path`. */
export const addressOf = (win: Window, path: string): string =>
  (win as { __INSPA_HASH__?: boolean }).__INSPA_HASH__ ? `/${win.location.search}#${path}` : path;
