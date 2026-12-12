/**
 * The preview of a draft's motion on the canvas (#1600; master doc › PM-Specs-DX › DX-13, PM-Specs-MO MO-1): the
 * stored motion of one scene (layer id → transitions and hover / press / focus states, as `GET /api/draft-scene/motion`
 * answers) as one stylesheet for the draft renderer, so hovering or pressing a draft element plays its state live.
 *
 * Browser-safe and pure (the editor can't import `@inspa/core`). Rules select `[data-layer="<id>"]`, the renderer's
 * attribute for a layer. The renderer paints a layer's own look inline, so state declarations carry `!important` to win
 * over it while the state holds; the transition sits on the base rule. `enter` is not previewed here (it plays on
 * Replay). Anything that could close a rule (quotes, braces, semicolons, angle brackets, backslashes) is dropped.
 */

export interface DraftMotionPreviewTransition {
  property: string;
  durationMs: number;
  easing: string;
  delayMs?: number;
}

export interface DraftMotionPreviewDecl {
  prop: string;
  value: string;
}

export interface DraftMotionPreviewEntry {
  transition?: readonly DraftMotionPreviewTransition[];
  states?: Partial<Record<"hover" | "active" | "focusVisible" | "enter", readonly DraftMotionPreviewDecl[]>>;
}

const LAYER_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const CSS_PROP = /^(all|--[A-Za-z0-9_-]{1,80}|-?[a-z][a-z-]{0,60})$/;
const SAFE = /^[^"'`;{}<>\\]*$/;
const ms = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? `${Math.round(n)}ms` : "0ms");

const PSEUDO: ReadonlyArray<readonly ["hover" | "active" | "focusVisible", string]> = [
  ["hover", ":hover"],
  ["active", ":active"],
  ["focusVisible", ":focus-visible"],
];

/** The stylesheet that previews one scene's motion; `""` when there's nothing to play. */
export function draftMotionPreviewCss(motion: Readonly<Record<string, DraftMotionPreviewEntry>> | null | undefined): string {
  const rules: string[] = [];
  for (const [id, entry] of Object.entries(motion ?? {})) {
    if (!LAYER_ID.test(id) || !entry || typeof entry !== "object") continue;
    const sel = `[data-layer="${id}"]`;
    const list = (entry.transition ?? [])
      .filter((t) => t && CSS_PROP.test(t.property) && typeof t.easing === "string" && SAFE.test(t.easing))
      .map((t) => [t.property, ms(t.durationMs), t.easing.trim(), ...(t.delayMs ? [ms(t.delayMs)] : [])].join(" "));
    if (list.length) rules.push(`${sel} { transition: ${list.join(", ")}; }`);
    for (const [state, pseudo] of PSEUDO) {
      const decls = (entry.states?.[state] ?? []).filter(
        (d) => d && CSS_PROP.test(d.prop) && d.prop !== "all" && typeof d.value === "string" && d.value.trim() && SAFE.test(d.value),
      );
      if (decls.length) rules.push(`${sel}${pseudo} { ${decls.map((d) => `${d.prop}: ${d.value.trim()} !important;`).join(" ")} }`);
    }
  }
  return rules.join("\n");
}
