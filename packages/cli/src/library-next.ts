/** What Next.js (and webpack) give an app's parts, for the Library's previews, which have no Next.js round them. */

/** Its own modules, as plain ones: a link, an image, a router that goes nowhere. */
export const NEXT: Readonly<Record<string, string>> = {
  "next/link": `import { createElement, forwardRef } from "react";
const href = (h) => (typeof h === "string" ? h : (h?.pathname ?? "#"));
export default forwardRef(function Link({ href: h, prefetch, replace, scroll, shallow, passHref, legacyBehavior, locale, onNavigate, ...rest }, ref) {
  return createElement("a", { ref, href: href(h), ...rest });
});
export const useLinkStatus = () => ({ pending: false });`,
  "next/image": `import { createElement, forwardRef } from "react";
const src = (s) => (typeof s === "string" ? s : (s?.src ?? s?.default?.src ?? s?.default));
export default forwardRef(function Image({ src: s, fill, priority, preload, quality, loader, placeholder, blurDataURL, unoptimized, overrideSrc, style, ...rest }, ref) {
  return createElement("img", { ref, src: src(s), style: fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", ...style } : style, ...rest });
});`,
  "next/navigation": `const go = () => {};
const router = { push: go, replace: go, refresh: go, back: go, forward: go, prefetch: go };
export const useRouter = () => router;
export const usePathname = () => "/";
const none = new URLSearchParams();
export const useSearchParams = () => none;
export const useParams = () => ({});
export const useSelectedLayoutSegment = () => null;
export const useSelectedLayoutSegments = () => [];
export const useServerInsertedHTML = go;
export const redirect = go;
export const permanentRedirect = go;
export const notFound = go;`,
  "next/router": `const go = async () => true;
const router = { pathname: "/", route: "/", asPath: "/", query: {}, isReady: true, push: go, replace: go, prefetch: go, back: go, reload: go, events: { on: go, off: go, emit: go } };
export const useRouter = () => router;
export default router;`,
  "next/dynamic": `import { createElement, lazy, Suspense } from "react";
export default function dynamic(load, options = {}) {
  const Part = lazy(async () => { const m = await (load.loader ?? load)(); return m.default ? m : { default: m }; });
  return (props) => createElement(Suspense, { fallback: options.loading ? createElement(options.loading) : null }, createElement(Part, props));
}`,
  "next/cache": `const go = () => {};
export const cacheLife = go, cacheTag = go, revalidatePath = go, revalidateTag = go, updateTag = go, refresh = go, unstable_noStore = go;
export const unstable_cache = (f) => f;`,
  "next/headers": `export const cookies = async () => ({ get: () => undefined, getAll: () => [], has: () => false });
export const headers = async () => new Headers();
export const draftMode = async () => ({ isEnabled: false });`,
  "next/head": "export default () => null;",
  "next/script": "export default () => null;",
  "next/font/local": `export default () => ({ className: "", variable: "", style: {} });`,
  "server-only": "export {};",
  "client-only": "export {};",
};

/** `next/font/google` has an export per font: each becomes a font that sets nothing (the app's own page classes do). */
export const withoutFonts = (code: string) =>
  code.replace(/import\s*\{([^}]*)\}\s*from\s*["']next\/font\/google["'];?/g, (_, names: string) =>
    names
      .split(",")
      .map(
        (n) =>
          n
            .trim()
            .split(/\s+as\s+/)
            .at(-1)!,
      )
      .filter(Boolean)
      .map((n) => `const ${n} = () => ({ className: "", variable: "", style: {} });`)
      .join(" "),
  );

/** A file written the older way (`module.exports = …`), which webpack lets a page import and a browser doesn't. */
export const asModule = (code: string) =>
  /^\s*(import|export)\b/m.test(code) || !/\bmodule\.exports\b/.test(code) ? code : `const module = { exports: {} };\n${code}\nexport default module.exports;`;

/** An `.svg` as a part, in an app set up to import them so (SVGR). */
export function drawing(svg: string): string {
  const [, attrs = "", inside = ""] = /<svg\b([^>]*)>([\s\S]*)<\/svg>/.exec(svg) ?? [];
  const props = Object.fromEntries(
    [...attrs.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
      .filter(([, name]) => !/^(xmlns|class$|style$|on|.*:)/.test(name!))
      .map(([, name, a, b]) => [name!.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()), a ?? b]),
  );
  return `import { createElement } from "react";
const inside = { __html: ${JSON.stringify(inside)} };
export default (props) => createElement("svg", { ...${JSON.stringify(props)}, ...props, dangerouslySetInnerHTML: inside });`;
}
