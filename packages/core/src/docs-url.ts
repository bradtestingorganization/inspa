/**
 * The public docs site, without a trailing slash (#1641). Empty for now: the repository is private,
 * so nothing a user sees may link to it, and there is no public docs URL yet (a founder decision).
 * Every link built on it (`docsLink`) is left out while it is empty; set it once the site is public.
 */
export const DOCS_URL: string = "";

/** A page of the public docs (`reviewing-handoffs.html`), or null while there is no public docs site. */
export function docsLink(page: string): string | null {
  return DOCS_URL ? `${DOCS_URL}/${page}` : null;
}
