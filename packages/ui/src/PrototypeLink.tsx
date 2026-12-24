/** `/__inspa/proto/<slug>` → `<slug>`, else null. */
export function prototypeSlugOf(route: string | null | undefined): string | null {
  const m = /^\/__inspa\/proto\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\/?(?:[?#].*)?$/.exec(route ?? "");
  return m ? m[1]! : null;
}
