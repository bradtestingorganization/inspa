/**
 * Tokens tab "Where used" (#356): what the UI asks the overlay for one token, and how
 * the answer and the server's file references read in the Tokens panel.
 */

/** One source line that references a token (`GET /api/tokens/usage`). */
export interface TokenRef {
  file: string;
  line: number;
  text: string;
  definition?: boolean;
}

/** `GET /api/tokens/usage` body → references (bad rows dropped). */
export function parseTokenRefs(body: unknown): { refs: TokenRef[]; truncated: boolean } {
  const o = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const refs = (Array.isArray(o.refs) ? o.refs : [])
    .filter((r): r is TokenRef => !!r && typeof r === "object" && typeof (r as TokenRef).file === "string" && Number.isFinite((r as TokenRef).line))
    .map((r) => ({
      file: r.file,
      line: Number(r.line),
      text: typeof r.text === "string" ? r.text : "",
      ...(r.definition === true ? { definition: true } : {}),
    }));
  return { refs, truncated: o.truncated === true };
}
