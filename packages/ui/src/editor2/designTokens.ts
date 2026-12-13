/**
 * The new editor's tokens for the inspector's fields and token picker (#547, IN-13, IN-14): `/api/tokens`, each with
 * its group (Colour, Space, Radius, Other, from `tokenKind`) and, when the design system's audit answers
 * (`/api/system/audit`), how many places use it. The audit is best-effort and never holds the tokens back: it gets
 * `AUDIT_MS`, then the picker shows no uses.
 */
import type { InspaApi } from "../api.js";
import { tokenKind, type TokenKind } from "../tokens.js";

/** A token as `@inspa/editor`'s fields take it (its `Token`), as plain data. */
export interface DesignToken {
  name: string;
  value: string;
  group: string;
  uses?: number;
  /** Per-theme values (`{ dark: "#5b7cff" }`), so drawn layers in a dark editor draw the dark value (DX-20, #1997). */
  themes?: Record<string, string>;
}

const AUDIT_MS = 800;

const GROUP: Record<TokenKind, string> = { color: "Colour", spacing: "Space", radius: "Radius", other: "Other" };

export async function designTokens(api: Pick<InspaApi, "getTokens" | "getSystemAudit">): Promise<DesignToken[]> {
  if (!api.getTokens) return [];
  const [list, audit] = await Promise.all([api.getTokens(), api.getSystemAudit ? withTimeout(api.getSystemAudit().catch(() => null)) : Promise.resolve(null)]);
  return list.tokens.map((t) => {
    const n = audit?.uses[t.name]?.n;
    return { name: t.name, value: t.value, group: GROUP[tokenKind(t)], ...(n !== undefined ? { uses: n } : {}), ...(t.themes ? { themes: t.themes } : {}) };
  });
}

function withTimeout<T>(p: Promise<T | null>): Promise<T | null> {
  return Promise.race([p, new Promise<null>((done) => setTimeout(() => done(null), AUDIT_MS))]);
}
