import { fileURLToPath } from "node:url";

/**
 * Resolve `@inspa/vite-plugin/protocol` to the plugin's source instead of its
 * built `dist/`, so the UI works on a clean clone without building the plugin.
 * Same for the guardrail engine (`@inspa/core/guardrails`, pure, browser-safe),
 * which the style inspector reuses to mark off-system values (#189), and the handoff
 * naming rules (`@inspa/core/naming`), so branch names shown early match the server (#193),
 * and the contrast math (`@inspa/core/contrast`, pure) for the Accessibility section (#281).
 */
export const protocolAlias = {
  "@inspa/vite-plugin/protocol": fileURLToPath(new URL("../vite-plugin/src/overlay/protocol.ts", import.meta.url)),
  "@inspa/core/guardrails": fileURLToPath(new URL("../core/src/guardrails/offSystem.ts", import.meta.url)),
  "@inspa/core/contrast": fileURLToPath(new URL("../core/src/guardrails/contrast.ts", import.meta.url)),
  "@inspa/core/naming": fileURLToPath(new URL("../core/src/naming.ts", import.meta.url)),
  // The edit timing parts (`@inspa/core/timing`, pure) for the Changes rows (#1372).
  "@inspa/core/timing": fileURLToPath(new URL("../core/src/edit/timing.ts", import.meta.url)),
  // The ticket draft and its Markdown (`@inspa/core/tickets`, pure) for Copy as Markdown (#1359).
  "@inspa/core/tickets": fileURLToPath(new URL("../core/src/tickets.ts", import.meta.url)),
};
