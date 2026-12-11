/**
 * A screen's readable default name (AU-1, #1190; master doc › V3-02 header lane: name, then route in mono). A frame
 * laid out from a route is named from its page component when the engine knows it ("InvoicesPage" → "Invoices"), else
 * from the route's last segment ("/invoices" → "Invoices", "/" → "Home", "/settings/billing" → "Billing", params
 * dropped). A name the user typed always wins; a saved label that only repeats the route is treated as no name, so old
 * canvases read the same way on open without rewriting their file.
 */

/** Words a page component's name ends with that say nothing about the screen ("InvoicesPage", "SettingsScreen"). */
const COMPONENT_SUFFIX = /(Page|Screen|View|Route)$/;
/** Component names that name no screen of their own: the route is the better name. */
const NAMELESS = new Set(["", "default", "index", "page", "app", "component", "anonymous"]);

/** "InvoiceDetailPage" → "Invoice detail"; null when the component names no screen. */
export function nameFromComponent(component: string | undefined | null): string | null {
  const raw = (component ?? "").trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(raw)) return null;
  const base = raw.replace(COMPONENT_SUFFIX, "");
  if (NAMELESS.has(base.toLowerCase())) return null;
  const words = base
    .replace(/[_$]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return null;
  // Sentence case: the first word capitalised, later words lower case unless they are an acronym ("API keys").
  return words.map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : /^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase())).join(" ");
}

/** A route segment that is a parameter or a route group, which names no screen: `:id`, `*`, `[id]`, `[...slug]`, `$id`, `(marketing)`. */
const isParam = (seg: string) => /^(:|\*|\$|\[.*\]$|\(.*\)$)/.test(seg);

/** "/settings/billing" → "Billing", "/" → "Home", "/invoices/:id" → "Invoices", "/api-keys" → "Api keys". */
export function nameFromRoute(route: string): string {
  const path = route.replace(/[?#].*$/, "");
  const segs = path.split("/").filter((s) => s && !isParam(s));
  const last = segs[segs.length - 1];
  if (!last) return "Home";
  let seg = last;
  try {
    seg = decodeURIComponent(last);
  } catch {
    // A malformed escape: keep the segment as written.
  }
  const words = seg
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[-_+.]+/g, " ")
    .trim();
  if (!words) return "Home";
  return words[0]!.toUpperCase() + words.slice(1);
}

/** The default name of a screen on `route`, from its page component when known. */
export function defaultScreenName(route: string, component?: string | null): string {
  return nameFromComponent(component) ?? nameFromRoute(route);
}

/** A label the user typed, or null when there is none (missing, blank, or only the route repeated). */
export function typedName(label: string | undefined | null, route: string): string | null {
  const t = label?.trim();
  return t && t !== route ? t : null;
}

/** What a screen is called: the name the user typed, else its readable default. */
export function screenName(s: { route: string; label?: string }, component?: string | null): string {
  return typedName(s.label, s.route) ?? defaultScreenName(s.route, component);
}
