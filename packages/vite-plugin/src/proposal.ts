/**
 * Component proposals (Ink's Scratch rule; @inspa/core's proposals.ts): a component that doesn't
 * exist yet is a draft (#28), `inspa/drafts/<kebab-name>/<Name>.tsx` (`StatCardDense` is in
 * `stat-card-dense/`), out of the app's source until it is promoted.
 *
 * The plugin serves its sheet at the hidden dev-only page `/__inspa/proposal/<Name>`, next to
 * prototype screens (./prototype.ts) and on the same terms: the app's own dev server renders it, the
 * module is stamped like app code (so the overlay can select it and the agent can edit it), the
 * app's global CSS is loaded and `componentHarness.wrapper` wraps it. The sheet shows the component
 * once per variant, from the module's `proposalVariants` export (sample props by variant name),
 * each in its own error boundary so one variant without the data it needs doesn't hide the others.
 *
 * Never part of a build: wired up in `configureServer`, and the module only resolves on the dev server.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { IMPORT_REACT, importBare, importModOrEmpty, importWrapperOrNone, moduleCode } from "./codegen.js";
import { DRAFTS_DIR, isPrototypeSlug } from "./prototype.js";

/** The proposal's sheet: `/__inspa/proposal/<Name>`. */
export const PROPOSAL_PATH = "/__inspa/proposal";
/** Module the sheet loads (`?name=…`). */
export const PROPOSAL_MODULE = "/@inspa/proposal";

const NAME = /^[A-Z][A-Za-z0-9]{0,79}$/;

/** A proposal name is a PascalCase identifier (so a safe file name and URL segment). */
export function isProposalName(name: string | null | undefined): name is string {
  return typeof name === "string" && NAME.test(name);
}

/**
 * The draft folder of proposal `name`: kebab case, `StatCardDense` → `stat-card-dense`, `HTMLBox` →
 * `html-box`. Undefined when `name` is not a proposal name or the folder would not be a draft name
 * (over 64 characters). The same rule as @inspa/core's `proposalDraftName`, which the plugin can't
 * import (test/drafts-rules.test.ts pins the two together).
 */
export function proposalFolder(name: string): string | undefined {
  if (!isProposalName(name)) return undefined;
  const kebab = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
  return isPrototypeSlug(kebab) ? kebab : undefined;
}

/** Root-relative module of proposal `name`, `inspa/drafts/<kebab>/<Name>.tsx`, or undefined when it has no draft folder. */
export function proposalModuleFile(name: string): string | undefined {
  const folder = proposalFolder(name);
  return folder && `${DRAFTS_DIR}/${folder}/${name}.tsx`;
}

/** The name in `/__inspa/proposal/<Name>` (or with a trailing `/`), or null for any other path. */
export function proposalNameFromPath(pathname: string): string | null {
  if (!pathname.startsWith(`${PROPOSAL_PATH}/`)) return null;
  return pathname.slice(PROPOSAL_PATH.length + 1).replace(/\/$/, "");
}

export function proposalExists(root: string, name: string): boolean {
  const file = proposalModuleFile(name);
  return file !== undefined && existsSync(path.join(root, file));
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function proposalHtml(name: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="inspa-proposal" content="${escapeHtml(name)}" />
    <title>${escapeHtml(name)} · Inspa proposal</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${escapeHtml(`${PROPOSAL_MODULE}?name=${encodeURIComponent(name)}`)}"></script>
  </body>
</html>
`;
}

export interface ProposalModuleInfo {
  name: string;
  /** Root-relative proposal file, or undefined when it doesn't exist. */
  file?: string;
  styles: string[];
  wrapper?: string;
}

/** The module that renders the proposal once per variant into `#root`, inside the wrapper. */
export function proposalModuleSource(info: ProposalModuleInfo): string {
  const head = [
    IMPORT_REACT,
    ...info.styles.map((s) => importBare(`/${s}`)),
    importModOrEmpty(info.file && `/${info.file}`),
    importWrapperOrNone(info.wrapper && `/${info.wrapper}`),
  ];
  const missing = info.file ? `${info.file} has no component named ${info.name}.` : `No proposal named "${info.name}" in ${DRAFTS_DIR}.`;
  const body = moduleCode`
    const h = React.createElement;
    const NAME = ${JSON.stringify(info.name)};
    const Comp = Mod[NAME] || Mod.default;
    const raw = Mod.proposalVariants;
    const variants = raw && typeof raw === "object" && Object.keys(raw).length ? raw : { Default: {} };
    const errText = (e) => (e && e.message) || String(e);
    class Boundary extends React.Component {
      constructor(p) { super(p); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error }; }
      render() {
        if (!this.state.error) return this.props.children;
        return h("p", { role: "note", "data-testid": "proposal-variant-error", style: { margin: 0, font: "12px/1.4 system-ui, sans-serif", color: "#8a6d00" } }, "Needs sample props: " + errText(this.state.error));
      }
    }
    const cell = (label, props) => h("section", { key: label, "data-proposal-variant": label, style: { display: "grid", gap: "8px", alignContent: "start" } },
      h("div", { style: { font: "500 11px/1 system-ui, sans-serif", color: "#6b6b6b", letterSpacing: ".02em" } }, label),
      h("div", null, h(Boundary, null, h(Comp, props && typeof props === "object" ? props : {}))));
    const body = typeof Comp === "function"
      ? h(Wrapper, null, h("div", { "data-testid": "proposal-sheet", style: { display: "flex", flexWrap: "wrap", gap: "24px", padding: "24px", alignItems: "flex-start" } }, Object.keys(variants).map((k) => cell(k, variants[k]))))
      : h("p", { role: "alert", "data-testid": "proposal-missing" }, ${JSON.stringify(missing)});
    createRoot(document.getElementById("root")).render(body);
  `;
  return head.join("") + body;
}
