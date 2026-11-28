/**
 * Link to screen (#437): on a prototype screen (`/__inspa/proto/<slug>`), make the selected
 * element navigate to another prototype screen. The server writes a real link in the prototype
 * (`href` on an `<a>`, `to` on a router `<Link>`, else the element wrapped in `<a href>`) that goes
 * to `/__inspa/proto/<other>`; at handoff it becomes the other page's real route.
 */
import { useEffect, useState } from "react";
import type { PrototypeInfo } from "./api.js";

export interface PrototypeLinkProps {
  /** The prototype screen being edited (its slug). */
  current: string;
  loadPrototypes: () => Promise<PrototypeInfo[]>;
  onLink: (href: string) => Promise<boolean>;
  busy?: boolean;
}

/** `/__inspa/proto/<slug>` → `<slug>`, else null. */
export function prototypeSlugOf(route: string | null | undefined): string | null {
  const m = /^\/__inspa\/proto\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\/?(?:[?#].*)?$/.exec(route ?? "");
  return m ? m[1]! : null;
}

export function PrototypeLink({ current, loadPrototypes, onLink, busy }: PrototypeLinkProps) {
  const [list, setList] = useState<PrototypeInfo[] | null>(null);
  const [target, setTarget] = useState("");
  useEffect(() => {
    let live = true;
    loadPrototypes().then(
      (l) => live && setList(l),
      () => live && setList([]),
    );
    return () => {
      live = false;
    };
  }, [loadPrototypes, current]);
  const others = (list ?? []).filter((p) => p.slug !== current);
  return (
    <section className="ip-proto-link" data-testid="prototype-link" aria-label="Link to screen">
      <h3 className="ip-props-title">Link to screen</h3>
      {list === null ? (
        <p className="ip-note">Loading screens…</p>
      ) : others.length === 0 ? (
        <p className="ip-note">Make another screen with + New screen to link to it.</p>
      ) : (
        <div className="ip-proto-link-row">
          <select aria-label="Screen to link to" value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy}>
            <option value="">Choose a screen…</option>
            {others.map((p) => (
              <option key={p.slug} value={p.route}>
                {p.slug}
              </option>
            ))}
          </select>
          <button type="button" disabled={busy || !target} onClick={() => void onLink(target)}>
            Link
          </button>
        </div>
      )}
    </section>
  );
}
