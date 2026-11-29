/**
 * The new editor's tokens for the inspector's fields and token picker (#547, IN-13, IN-14): `/api/tokens`, each with
 * its group (Colour, Space, Radius, Other, from `tokenKind`) and, when the design system's audit answers
 * (`/api/system/audit`), how many places use it. The audit is best-effort: without it the picker shows no uses.
 */
import type { InspaApi } from "../api.js";
import { tokenKind, type TokenKind } from "../tokens.js";

/** A token as `@inspa/editor`'s fields take it (its `Token`), as plain data. */
export interface DesignToken {
  name: string;
  value: string;
  group: string;
  uses?: number;
}

const GROUP: Record<TokenKind, string> = { color: "Colour", spacing: "Space", radius: "Radius", other: "Other" };

export async function designTokens(api: Pick<InspaApi, "getTokens" | "getSystemAudit">): Promise<DesignToken[]> {
  if (!api.getTokens) return [];
  const [list, audit] = await Promise.all([api.getTokens(), api.getSystemAudit ? api.getSystemAudit().catch(() => null) : Promise.resolve(null)]);
  return list.tokens.map((t) => {
    const n = audit?.uses[t.name]?.n;
    return { name: t.name, value: t.value, group: GROUP[tokenKind(t)], ...(n !== undefined ? { uses: n } : {}) };
  });
}
