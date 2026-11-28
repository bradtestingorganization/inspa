/**
 * Can the client's `<script src>` run under a server-rendered page's Content-Security-Policy (#1631)?
 *
 * `injectClientIntoHtml` (./ssr-html.ts) appends `<script type="module" src="/@inspa/client">` to a
 * page the app's own dev server rendered. A page whose response enforces a CSP with a nonce (often
 * with `'strict-dynamic'`) blocks a script without that nonce, so the tag must carry the response's
 * own nonce: the app's dev server adding its own dev-only script to its own response. The nonce is
 * read from that response's header and used for that response only; the header is never changed.
 *
 * For each enforced policy (`Content-Security-Policy`; `-Report-Only` never blocks and is ignored),
 * the directive that governs a `<script src>` is `script-src-elem`, else `script-src`, else
 * `default-src`; a policy with none of them allows it. The source list then:
 * - has `'nonce-X'`: allowed with nonce X;
 * - else has `'strict-dynamic'`, or is `'none'`, or has only hashes: blocked (host sources and
 *   `'self'` are ignored under `'strict-dynamic'`; a hash can't match an external script here);
 * - else allows it when it has `'self'`, `*`, the page's scheme (`http:`), or a host source that
 *   matches the page's own host and the client's path.
 * A script element has one nonce: two policies that need different nonces block it too.
 * A policy delivered in `<meta http-equiv>` is not seen here (the page's bytes are not read).
 */

export type ClientCsp = { allowed: true; nonce?: string } | { allowed: false; directive: string; why: string; fix: string };

const ADD_NONCE = "give it a 'nonce-…' that the page's own scripts use too (Inspa puts the response's nonce on its script)";

const NONCE = /^'nonce-([A-Za-z0-9+/_=-]+)'$/i;
const HASH = /^'sha(256|384|512)-/i;

/** The policies in header values: one header may carry several, separated by commas. */
export function policiesOf(values: readonly string[]): Map<string, string[]>[] {
  const out: Map<string, string[]>[] = [];
  for (const value of values) {
    for (const policy of value.split(",")) {
      const directives = new Map<string, string[]>();
      for (const part of policy.split(";")) {
        const [name, ...sources] = part.trim().split(/\s+/);
        if (!name) continue;
        const key = name.toLowerCase();
        if (!directives.has(key)) directives.set(key, sources); // the first of a repeated directive wins
      }
      if (directives.size) out.push(directives);
    }
  }
  return out;
}

/** Whether a host source (`localhost:5173`, `http://*.example.com/path/`) matches the client's URL on this page. */
function hostMatches(source: string, host: string, scheme: string, path: string): boolean {
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*|(?:\*\.)?[^/:]+)(?::(\*|\d+))?(\/.*)?$/i.exec(source);
  if (!m) return false;
  const [, srcScheme, srcHost, srcPort, srcPath] = m;
  if (srcScheme && srcScheme.toLowerCase() !== scheme && !(srcScheme.toLowerCase() === "http" && scheme === "https")) return false;
  const [pageHost, pagePort = scheme === "https" ? "443" : "80"] = host.toLowerCase().split(/:(?=\d+$)/);
  const sh = srcHost!.toLowerCase();
  if (sh !== "*" && !(sh.startsWith("*.") ? pageHost!.endsWith(sh.slice(1)) : sh === pageHost)) return false;
  const port = srcPort ?? (srcScheme ? (srcScheme.toLowerCase() === "https" ? "443" : "80") : scheme === "https" ? "443" : "80");
  if (port !== "*" && port !== pagePort) return false;
  if (srcPath && srcPath !== "/") return srcPath.endsWith("/") ? path.startsWith(srcPath) : path === srcPath;
  return true;
}

/**
 * Whether `<script src=clientPath>` runs on a page served with these enforced CSP header values, from
 * `host` over `scheme`, and with which nonce.
 */
export function clientCsp(enforced: readonly string[], clientPath: string, host: string, scheme: "http" | "https"): ClientCsp {
  let nonce: string | undefined;
  for (const policy of policiesOf(enforced)) {
    const directive = ["script-src-elem", "script-src", "default-src"].find((d) => policy.has(d));
    if (!directive) continue;
    const sources = policy.get(directive)!;
    const lower = sources.map((s) => s.toLowerCase());
    const nonces = sources.map((s) => NONCE.exec(s)?.[1]).filter((n): n is string => !!n);
    if (nonces.length) {
      if (nonce !== undefined && !nonces.includes(nonce)) {
        return {
          allowed: false,
          directive,
          why: "two Content-Security-Policy headers need different nonces, and a script can carry only one",
          fix: "use the same nonce in every enforced policy",
        };
      }
      nonce ??= nonces[0];
      continue;
    }
    if (lower.includes("'strict-dynamic'")) {
      return { allowed: false, directive, why: "it has 'strict-dynamic' and no nonce, so only scripts with a matching hash can load", fix: ADD_NONCE };
    }
    if (lower.includes("'self'") || lower.includes("*") || lower.includes(`${scheme}:`)) continue;
    if (sources.some((s) => !s.startsWith("'") && !s.endsWith(":") && hostMatches(s, host, scheme, clientPath))) continue;
    const hashOnly = sources.length > 0 && sources.every((s) => HASH.test(s) || s.startsWith("'unsafe-") || s.startsWith("'report-"));
    return {
      allowed: false,
      directive,
      why: hashOnly ? "it allows scripts only by hash" : "it has no nonce and no source that matches the page's own origin",
      fix: `${ADD_NONCE}, or add 'self'`,
    };
  }
  return nonce === undefined ? { allowed: true } : { allowed: true, nonce };
}
