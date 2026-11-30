/**
 * Connectors found in the code, host side (FR-12; `GET /api/connectors`, engine #314): each link or redirect whose
 * source file belongs to a screen becomes an arrow from that screen's frame to the frame of the route it lands on,
 * with its kind, the element's text and its source. A link in a file every screen shows (a nav: `from` is empty) starts
 * from every screen that is not its target, faint until its frame is selected or hovered (FR-12). The flow arrows (steps a flow orders) stay beside them.
 */
import { matchRoute, routePath, type Arrow, type DocStore, type Frame } from "@inspa/editor";
import { useEffect } from "react";

interface CodeConnector {
  kind: "link" | "redirect";
  from: string[];
  to: string;
  text?: string;
  source: { file: string; line: number };
}

/** The flow arrows (no kind) plus one arrow per found connector between frames, each pair and kind once. */
export function withFound(arrows: readonly Arrow[], frames: readonly Frame[], found: readonly CodeConnector[]): Arrow[] {
  const screens = frames.filter((f) => !f.draft && !f.stateOf && f.route);
  const out: Arrow[] = arrows.filter((a) => !a.kind);
  const seen = new Set<string>();
  for (const c of found) {
    for (const from of screens.filter((f) => !c.from.length || c.from.some((p) => matchRoute(p, routePath(f.route))))) {
      for (const to of screens.filter((f) => matchRoute(c.to, routePath(f.route)))) {
        const key = `${from.id}>${to.id}>${c.kind}>${c.text ?? ""}`;
        if (from.id === to.id || seen.has(key)) continue;
        seen.add(key);
        out.push({ from: from.id, to: to.id, kind: c.kind, ...(c.text ? { text: c.text } : {}), source: c.source });
      }
    }
  }
  return out;
}

export function useHostConnectors(doc: DocStore): void {
  useEffect(() => {
    let live = true;
    let found: CodeConnector[] = [];
    const feed = () => {
      const s = doc.getState();
      const next = withFound(s.arrows, s.frames, found);
      if (JSON.stringify(next) !== JSON.stringify(s.arrows)) s.mirror({ arrows: next });
    };
    void fetch("/api/connectors")
      .then((r) => (r.ok ? r.json() : { connectors: [] }))
      .then((b: { connectors?: CodeConnector[] }) => {
        if (!live) return;
        found = Array.isArray(b.connectors) ? b.connectors : [];
        feed();
      })
      .catch(() => undefined);
    const off = doc.subscribe((s, prev) => {
      if (s.frames !== prev.frames || s.arrows !== prev.arrows) feed();
    });
    return () => {
      live = false;
      off();
    };
  }, [doc]);
}
