/**
 * Page links (#1374): the same-origin pages this page's anchors point to, so the canvas can draw
 * arrows between screens that link to each other. Router links render `<a href>`, so anchors
 * cover them. Links that only appear in the app's navigation (a `<nav>`, the page's own header
 * or footer) are told apart from links in the page's content: every page has the former, and
 * an arrow for each would say nothing. Pure DOM reading, so it is unit tested directly.
 */
import { MAX_PAGE_LINKS, isAppPath } from "./protocol.js";

const OVERLAY_ATTRIBUTE = "data-inspa-overlay";
const NAV = 'nav, [role="navigation"], footer, [role="contentinfo"]';

/** Is the anchor part of the app's navigation: in a `<nav>` or footer, or in the page's banner header? */
function inNavigation(a: Element): boolean {
  if (a.closest(NAV)) return true;
  const header = a.closest('header, [role="banner"]');
  return !!header && !header.closest("main, article, section");
}

export interface PageLinkPaths {
  /** Paths at least one anchor in the page's content points to. */
  links: string[];
  /** Paths only the navigation points to. */
  nav: string[];
}

/** Paths (no query, hash or trailing slash) of the page's same-origin `<a href>`s, each once, in document order. */
export function collectPageLinks(doc: Document, max = MAX_PAGE_LINKS): PageLinkPaths {
  const here = doc.defaultView?.location;
  const origin = here?.origin ?? "";
  /** path → is it linked from the content (true) or only from navigation (false)? */
  const seen = new Map<string, boolean>();
  for (const a of Array.from(doc.querySelectorAll("a[href]"))) {
    if (a.closest(`[${OVERLAY_ATTRIBUTE}]`) || a.hasAttribute("download")) continue;
    let url: URL;
    try {
      url = new URL(a.getAttribute("href") ?? "", here?.href ?? undefined);
    } catch {
      continue;
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== origin) continue;
    const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") || "/" : url.pathname;
    if (!isAppPath(path)) continue;
    const content = !inNavigation(a);
    if (!seen.has(path) && seen.size >= max) continue;
    seen.set(path, (seen.get(path) ?? false) || content);
  }
  const paths = [...seen];
  return { links: paths.filter(([, content]) => content).map(([p]) => p), nav: paths.filter(([, content]) => !content).map(([p]) => p) };
}
