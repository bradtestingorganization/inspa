// The product was called Inplace until #1641 (now Inspa, #1674). The plugin reads INSPA_PREVIEW and falls back to INPLACE_PREVIEW for one release (preview deploys set it).
// tools/rename-product.mjs leaves its Inplace names alone. The block below is a byte-identical copy of
// applyLegacyEnv in packages/core/src/legacy-names.ts (the plugin does not depend on @inspa/core);
// packages/core/src/legacy-names.test.ts fails if it drifts.

// ---- applyLegacyEnv: copied verbatim to cloud and packages/vite-plugin ----
const OLD_ENV_PREFIX = "INPLACE_";
const NEW_ENV_PREFIX = "INSPA_";
let warnedEnv = false;

/**
 * Read `INSPA_X` first and fall back to `INPLACE_X`: every `INPLACE_X` that is set while `INSPA_X`
 * is not is copied to `INSPA_X` in `vars` (the environment), so code that reads `INSPA_X` sees it, and child
 * processes inherit both. Warns once per process, naming the old variables. Returns the names copied.
 */
export function applyLegacyEnv(
  vars: Record<string, string | undefined> = process.env,
  warn: (message: string) => void = (m) => process.stderr.write(m),
): string[] {
  const copied: string[] = [];
  for (const key of Object.keys(vars)) {
    if (!key.startsWith(OLD_ENV_PREFIX)) continue;
    const next = NEW_ENV_PREFIX + key.slice(OLD_ENV_PREFIX.length);
    if (vars[next] !== undefined || vars[key] === undefined) continue;
    vars[next] = vars[key];
    copied.push(key);
  }
  if (copied.length && !warnedEnv) {
    warnedEnv = true;
    const list = copied.sort().map((k) => `${k} -> ${NEW_ENV_PREFIX}${k.slice(OLD_ENV_PREFIX.length)}`).join(", ");
    warn(`inspa: deprecated environment variable${copied.length === 1 ? "" : "s"} (the product is now called Inspa): ${list}. The old names still work for one release; rename them.\n`);
  }
  return copied;
}
// ---- end applyLegacyEnv ----
