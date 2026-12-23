/**
 * Prototype screens on an app opened through the proxy (no build plugin): `/__inspa/proto/<slug>` is the dev server's own
 * page, so its client, React refresh and the overlay are there, with the app's entry module swapped for one that mounts
 * `inspa/drafts/<slug>/A.tsx` (or `?take=B`). That module is a file under `.inspa/` (git-ignored), where the dev server
 * compiles it like any other. Same page as the Vite plugin's (vite-plugin `prototype.ts`): with `?over=/invoices` the real
 * page is drawn behind it, `?row=` is the row it was opened from (its `row` prop), and `?motion=` says how it comes in.
 *
 * shortcut: Vite and React only, add another dev server when one of its apps needs prototypes.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ensureScratchDir } from "@inspa/core";

const PROTO = /^\/__inspa\/proto\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\/?$/;

/** The draft and take a proxy URL asks for, or null for any other URL. */
export function prototypeAsked(url: string): { slug: string; take: string } | null {
  const [pathname, query] = url.split("#")[0]!.split("?");
  const m = PROTO.exec(pathname!);
  if (!m) return null;
  const take = new URLSearchParams(query).get("take") ?? "A";
  return { slug: m[1]!, take: /^[A-Z]$/.test(take) ? take : "A" };
}

const ENTRY = /<script\b(?=[^>]*\btype=["']module["'])[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi;

/** The stylesheets the app's entry imports from its own files, as root-relative URLs. */
function entryStyles(root: string, entry: string): string[] {
  const file = path.join(root, entry.split("?")[0]!);
  if (!existsSync(file)) return [];
  const dir = path.posix.dirname(entry.split("?")[0]!);
  return [...readFileSync(file, "utf8").matchAll(/^\s*import\s+["']([^"']+\.(?:css|scss|sass|less))["']/gm)].map((m) =>
    m[1]!.startsWith(".") ? path.posix.join(dir, m[1]!) : m[1]!,
  );
}

function mountSource(slug: string, take: string, styles: readonly string[]): string {
  return `import React from "react";
import { createRoot } from "react-dom/client";
${styles.map((s) => `import ${JSON.stringify(s)};\n`).join("")}import * as Mod from ${JSON.stringify(`/inspa/drafts/${slug}/${take}.tsx`)};
const h = React.createElement;
class Boundary extends React.Component {
  constructor(p) { super(p); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  render() { return this.state.error ? h("p", { role: "alert", "data-testid": "prototype-error" }, "This prototype screen failed to render: " + (this.state.error.message || this.state.error)) : this.props.children; }
}
const root = document.getElementById("root") || document.body.appendChild(Object.assign(document.createElement("div"), { id: "root" }));
const q = new URLSearchParams(location.search);
const over = q.get("over");
// The row it was opened from, by its columns' names.
let row;
try { row = JSON.parse(q.get("row")) ?? undefined; } catch {}
if (over && /^\\/(?!\\/|__inspa)/.test(over)) {
  const page = document.createElement("iframe");
  page.src = over;
  page.title = "The page behind it";
  page.inert = true;
  page.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
  document.body.prepend(page);
  root.style.position = "relative";
}
(root.inspaRoot ??= createRoot(root)).render(h(Boundary, null, Mod.default ? h(Mod.default, { row }) : h("p", { role: "alert" }, "This prototype screen has no default export.")));
const from = { fade: {}, rise: { transform: "translateY(24px)" }, slide: { transform: "translateX(48px)" } }[q.get("motion")];
if (from && !matchMedia("(prefers-reduced-motion: reduce)").matches)
  root.animate([{ opacity: 0, ...from }, { opacity: 1, transform: "none" }], { duration: Number(q.get("ms")) || 220, easing: { quick: "cubic-bezier(.2,0,0,1)", even: "linear" }[q.get("feel")] || "cubic-bezier(.22,1,.36,1)" });
`;
}

/** The page for a prototype screen, from the dev server's own `html`, or a line saying why there is none. */
export async function prototypePage(root: string, asked: { slug: string; take: string }, html: string): Promise<{ html: string } | { error: string }> {
  if (!existsSync(path.join(root, "inspa/drafts", asked.slug, `${asked.take}.tsx`))) return { error: "There is no such prototype screen." };
  if (!html.includes("/@vite/client")) return { error: "Prototype screens show in Vite apps for now. This app's dev server isn't one." };
  const entry = [...html.matchAll(ENTRY)].map((m) => m[1]!).find((src) => src.startsWith("/") && !src.startsWith("/@"));
  if (!entry) return { error: "This app's page has no entry module to start from." };
  const file = `.inspa/proto/${asked.slug}-${asked.take}.jsx`;
  const abs = path.join(root, file);
  const source = mountSource(asked.slug, asked.take, entryStyles(root, entry));
  if (!existsSync(abs) || readFileSync(abs, "utf8") !== source) {
    await ensureScratchDir(root);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, source);
  }
  return { html: html.replace(ENTRY, (tag, src: string) => (src === entry ? `<script type="module" src="/${file}"></script>` : tag)) };
}
