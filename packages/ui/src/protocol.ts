/**
 * The overlay ↔ UI postMessage protocol. The message shapes and their types come from
 * `@inspa/protocol` (packages/protocol/src/overlay/), the single source of truth (#50): this
 * module re-exports those types, plus the runtime constants and helpers the UI uses, which the
 * overlay owns and runs (`@inspa/vite-plugin/protocol`, packages/vite-plugin/src/overlay/protocol/),
 * and adds the UI's own selection helpers.
 *
 * The types are type-only (`export type *`), so the UI bundle carries no zod. Tests, typecheck,
 * and `vite dev/build` resolve `@inspa/vite-plugin/protocol` to the plugin's TypeScript source
 * (see protocolAlias.ts, tsconfig.json), so a clean clone works without building the plugin first.
 */
import type { InspaElementInfo } from "@inspa/protocol";

export type * from "@inspa/protocol";

// Runtime values the overlay owns. A name here shadows the same name in `@inspa/protocol` (a few
// constants live in both, typed against each other), so the UI gets the overlay's value.
export {
  dataStateOf,
  FORCED_STATES,
  forwardsKey,
  HOT_UPDATE_MESSAGE,
  isAriaState,
  isInspaMessage,
  isWheelKey,
  MAX_CHECK_MARKS,
  parseDataStates,
  parseKeyPointer,
  parsePageLinks,
  parseRequestHold,
  PRESENT_QUERY,
  PROTOCOL_VERSION,
  requestHoldLabel,
  requestHoldOf,
  stateCss,
  STRESS_MODES,
  STRESS_TEXT_MODES,
  supportsState,
  TOKEN_USAGE_PROPERTIES,
  withDataState,
  withRequestHold,
} from "@inspa/vite-plugin/protocol";

/** The selection the UI keeps and sends to `POST /api/edit`. */
export type Selection = InspaElementInfo;

/** One more element of a multi-selection edit (#257): where to edit it (its call site for an instance). */
export interface AlsoTarget {
  src: string;
  component?: string;
  usage?: string;
  props?: Selection["props"];
  /**
   * Their components (#1368, multiScope.ts): `component` means `src` is a shared component's
   * definition, edited once for every use; `uses` is how many uses that is.
   */
  scope?: EditScope;
  definition?: string;
  uses?: number;
}

/** The edit selection for a multi-selection (#257): the primary plus every other element at its own site. */
export type MultiEditSelection = EditSelection & {
  also?: AlsoTarget[];
  /** Select matching (#445): how many elements the edit covers (several may share one source location). */
  count?: number;
};

/** Which code a shared-component selection edits (#118). */
export type EditScope = "instance" | "component";

/** What `POST /api/edit` receives: the selection retargeted to the designer's choice. */
export type EditSelection = Selection & { scope?: EditScope; definition?: string; uses?: number };

function parseSrc(src: string): Selection["source"] {
  const m = /^(.+?):(\d+)(?::(\d+))?$/.exec(src.trim());
  if (!m || !m[1] || !m[2]) return null;
  return { file: m[1], line: Number(m[2]), column: m[3] ? Number(m[3]) : 1 };
}

/**
 * The selection to send for the chosen scope. Without a `usage` (not a composite
 * like `<Button>`) the selection is sent unchanged. `instance` points `src` at the
 * call site and keeps the definition in `definition`; `component` keeps `src`.
 */
export function editTarget(sel: Selection, scope: EditScope, uses?: number): EditSelection {
  if (!sel.usage) return sel;
  const extra = typeof uses === "number" ? { uses } : {};
  if (scope === "component") return { ...sel, scope, ...extra };
  return { ...sel, src: sel.usage, source: parseSrc(sel.usage), scope, definition: sel.src, ...extra };
}
