/**
 * Which framework, build and React combinations Inspa works with, in plugin mode and in zero-config
 * (proxy) mode (#1444). One table, used by `inspa doctor` and printed in https://inspa.app/docs/cli.html
 * ("What doctor knows works"); the docs drift test (doctor-support.test.ts, next to the docs) fails when the docs, this table or the compat
 * fixtures (scripts/compat/test/fixtures/<name>/compat.json) disagree.
 *
 * Every row is proven by the compat fixture it names, except rows with `fixture: null`, which record a
 * known limit stated in https://inspa.app/docs/cli.html. A combination that has no row is "untested", never "unsupported".
 */
import type { DetectedProject, ProjectFramework } from "./detect/index.js";

/**
 * - `supported`: the fixture passes in this mode.
 * - `partial`: it passes, with a limit the `note` names.
 * - `known-failing`: the fixture is expected to fail in this mode until `ticket` is done.
 * - `unsupported`: known not to work, for the reason in `note`.
 * - `no-plugin`: Inspa has no build plugin for this bundler.
 * - `untested`: no row for this combination.
 */
export type SupportStatus = "supported" | "partial" | "known-failing" | "unsupported" | "no-plugin" | "untested";

export interface ModeSupport {
  status: SupportStatus;
  ticket?: number;
  note?: string;
}

export interface SupportRow {
  framework: Exclude<ProjectFramework, "unknown">;
  /** vite: `babel` (`@vitejs/plugin-react`, also no React plugin) | `swc`; next: `<pages|app>-<webpack|turbopack>`; else none. */
  variant?: string;
  /** "18", "19", or a minor such as "19.0" (a minor row is matched before its major row). */
  react: string;
  plugin: ModeSupport;
  zeroConfig: ModeSupport;
  /** The compat fixture that proves the row; null for a documented limit. */
  fixture: string | null;
}

const ok: ModeSupport = { status: "supported" };
const noPlugin: ModeSupport = { status: "no-plugin" };
const REACT_19_0 = "React 19.0 does not record where an element was written; React 19.1 or later does";

export const SUPPORT: readonly SupportRow[] = [
  { framework: "vite", variant: "babel", react: "18", plugin: ok, zeroConfig: ok, fixture: "vite-react18" },
  { framework: "vite", variant: "babel", react: "19.0", plugin: ok, zeroConfig: { status: "unsupported", note: REACT_19_0 }, fixture: null },
  { framework: "vite", variant: "babel", react: "19", plugin: ok, zeroConfig: ok, fixture: "vite-react19" },
  // The same combination with React Router's createBrowserRouter, module-scope route elements and nested layouts (#1688).
  // findSupport answers with the first row of a combination; this one proves the same statuses on a routed app.
  { framework: "vite", variant: "babel", react: "19", plugin: ok, zeroConfig: ok, fixture: "vite-react19-data-router" },
  { framework: "vite", variant: "swc", react: "18", plugin: ok, zeroConfig: ok, fixture: "vite-swc-react18" },
  { framework: "vite", variant: "swc", react: "19.0", plugin: ok, zeroConfig: { status: "unsupported", note: REACT_19_0 }, fixture: null },
  { framework: "vite", variant: "swc", react: "19", plugin: ok, zeroConfig: ok, fixture: "vite-swc-react19" },
  { framework: "react-router", react: "19", plugin: ok, zeroConfig: ok, fixture: "react-router7" },
  { framework: "remix", react: "18", plugin: ok, zeroConfig: ok, fixture: "remix2" },
  { framework: "next", variant: "pages-webpack", react: "18", plugin: ok, zeroConfig: ok, fixture: "next-pages-react18" },
  { framework: "next", variant: "pages-webpack", react: "19", plugin: ok, zeroConfig: ok, fixture: "next-pages-react19" },
  {
    framework: "next",
    variant: "app-webpack",
    react: "19",
    plugin: ok,
    zeroConfig: { status: "partial", note: "elements a Server Component renders cannot be selected without the plugin" },
    fixture: "next-app-client",
  },
  { framework: "cra", react: "18", plugin: noPlugin, zeroConfig: ok, fixture: "cra5-react18" },
  { framework: "webpack", react: "18", plugin: noPlugin, zeroConfig: ok, fixture: "webpack-babel-react18" },
  { framework: "webpack", react: "19", plugin: noPlugin, zeroConfig: ok, fixture: "webpack-babel-react19" },
];

/** The table's variant for a detected project, or null when it has none (or none can be told). */
export function supportVariant(project: Pick<DetectedProject, "framework" | "vite" | "next">): string | null {
  if (project.framework === "vite") return project.vite?.reactPlugin === "swc" ? "swc" : "babel";
  if (project.framework === "next") {
    const router = project.next?.router;
    if (!router) return null;
    return `${router === "pages" ? "pages" : "app"}-${project.next?.turbopack ? "turbopack" : "webpack"}`;
  }
  return null;
}

/** The row for a framework, variant and React version ("19.1.0", "19", ...), or null: untested. */
export function findSupport(framework: ProjectFramework, variant: string | null, react: string | null): SupportRow | null {
  if (framework === "unknown" || !react) return null;
  const matches = (row: SupportRow) => react === row.react || react.startsWith(`${row.react}.`);
  return SUPPORT.find((row) => row.framework === framework && (row.variant ?? null) === variant && matches(row)) ?? null;
}

export const UNTESTED: ModeSupport = { status: "untested" };

/** One mode's support in a few words: "supported", "known failing (#1234)", ... */
export function describeSupport(mode: ModeSupport): string {
  const words: Record<SupportStatus, string> = {
    supported: "supported",
    partial: "partly supported",
    "known-failing": "known failing",
    unsupported: "not supported",
    "no-plugin": "no plugin for this bundler",
    untested: "untested",
  };
  const ticket = mode.ticket ? ` (#${mode.ticket})` : "";
  const note = mode.note ? `: ${mode.note}` : "";
  return `${words[mode.status]}${ticket}${note}`;
}

const FRAMEWORK_LABELS: Record<SupportRow["framework"], string> = {
  vite: "Vite",
  next: "Next.js",
  "react-router": "React Router 7",
  remix: "Remix 2 (Vite)",
  astro: "Astro",
  cra: "Create React App",
  webpack: "webpack",
};
const VARIANT_LABELS: Record<string, string> = {
  babel: "plugin-react (Babel or Oxc)",
  swc: "plugin-react-swc",
  "pages-webpack": "Pages Router, webpack",
  "app-webpack": "App Router, webpack",
  "pages-turbopack": "Pages Router, Turbopack",
  "app-turbopack": "App Router, Turbopack",
};

/** "Vite, plugin-react-swc" for a row or a detected project. */
export function supportLabel(framework: SupportRow["framework"], variant: string | null | undefined): string {
  const v = variant ? VARIANT_LABELS[variant] : undefined;
  return v ? `${FRAMEWORK_LABELS[framework]}, ${v}` : FRAMEWORK_LABELS[framework];
}

/** The table as Markdown, exactly as https://inspa.app/docs/cli.html prints it. */
export function supportTableMarkdown(): string {
  const cell = (m: ModeSupport) => describeSupport(m).replace(/\|/g, "\\|");
  const rows = SUPPORT.map(
    (r) => `| ${supportLabel(r.framework, r.variant)} | ${r.react} | ${cell(r.plugin)} | ${cell(r.zeroConfig)} | ${r.fixture ? `\`${r.fixture}\`` : "documented limit"} |`,
  );
  return ["| Framework and build | React | Plugin mode | Zero-config mode | Proven by |", "| --- | --- | --- | --- | --- |", ...rows].join("\n");
}
