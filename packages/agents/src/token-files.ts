/**
 * Which files are design tokens. Moved byte-identical from `@inspa/core`'s guardrails/visual-only.ts (#200), because
 * the leases (`./leases.ts`) need it and `@inspa/agents` imports nothing from core. visual-only re-exports it.
 */

/** Design-token files: `tokens.json`, `*.tokens.json`, `design-tokens.ts`, a Tailwind config. */
export function isTokenFile(file: string): boolean {
  const base = baseName(file);
  return /^(?:design-)?tokens?\.(?:json|[cm]?[jt]s)$/i.test(base) || /\.tokens\.json$/i.test(base) || /^tailwind\.config\.[cm]?[jt]s$/i.test(base);
}

function baseName(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1);
}
