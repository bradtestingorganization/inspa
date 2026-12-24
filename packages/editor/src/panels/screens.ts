/** What a row of the Pages list says and what "Find a page" finds, pure so they can be tested without a DOM. */
import type { Frame } from "../doc.js";

/** What a row says on the right: the page's address, or why it isn't one. */
export function detailOf(f: Frame): { detail: string; problem: boolean } {
  if (f.crashed) return { detail: "won't load", problem: true };
  return { detail: f.draft ? "prototype" : f.route || "/", problem: false };
}

const norm = (s: string) => s.trim().toLowerCase();

/** A search hit: the query in the name or in the address. */
export function matchesPage(f: Frame, query: string): boolean {
  const q = norm(query);
  return f.name.toLowerCase().includes(q) || detailOf(f).detail.toLowerCase().includes(q);
}

/** The app's pages that are not on the canvas, the ones the query finds. */
export function offCanvas(missing: readonly string[], names: Readonly<Record<string, string>> = {}, query = ""): { route: string; name: string }[] {
  const q = norm(query);
  return missing.map((route) => ({ route, name: names[route] ?? route })).filter((p) => `${p.name}\n${p.route}`.toLowerCase().includes(q));
}

export interface Segment {
  text: string;
  hit: boolean;
}

/** `text` cut into the parts the query hits (each drawn in a <mark>) and the parts between. */
export function markSegments(text: string, query: string): Segment[] {
  const q = norm(query);
  if (!q || !text) return text ? [{ text, hit: false }] : [];
  const lower = text.toLowerCase();
  const out: Segment[] = [];
  let at = 0;
  for (let i = lower.indexOf(q); i !== -1; i = lower.indexOf(q, i + q.length)) {
    if (i > at) out.push({ text: text.slice(at, i), hit: false });
    out.push({ text: text.slice(i, i + q.length), hit: true });
    at = i + q.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}
