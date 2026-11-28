/**
 * Turns the modules a folder holds into an ordered list (#1465). `steps/index.ts` and `screens/index.ts`
 * each hand it an eager `import.meta.glob`, so adding a module to the folder is the whole registration.
 */
export interface Registered {
  /** Unique within its list. */
  id: string;
  /** Lower comes first. Default 100; ties go by id. */
  order?: number;
}

export const DEFAULT_ORDER = 100;

/**
 * Every module's `key` export, sorted by `order` then `id`. A module without that export is a helper and is
 * skipped. Throws when two modules use one id, naming both files.
 */
export function collect<T extends Registered>(modules: Record<string, unknown>, key: string): T[] {
  const from = new Map<string, string>();
  const all: T[] = [];
  for (const file of Object.keys(modules).sort()) {
    const item = (modules[file] as Record<string, unknown> | undefined)?.[key] as T | undefined;
    if (!item) continue;
    if (typeof item.id !== "string" || !item.id) throw new Error(`${file}: its \`${key}\` export needs an id`);
    const first = from.get(item.id);
    if (first) throw new Error(`Launcher ${key} "${item.id}" is defined twice: in ${first} and ${file}`);
    from.set(item.id, file);
    all.push(item);
  }
  return all.sort((a, b) => (a.order ?? DEFAULT_ORDER) - (b.order ?? DEFAULT_ORDER) || a.id.localeCompare(b.id));
}
